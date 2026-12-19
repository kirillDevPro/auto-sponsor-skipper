/**
 * content/content.js — orchestrator, loaded last. Wires navigation → segment
 * fetch → skip engine + timeline markers, and re-applies both on live settings
 * changes.
 *
 * A monotonically increasing `token` guards against a stale async result: it is
 * bumped on EVERY navigation (including leaving a watch page), so a fetch that
 * resolves after the user has moved on is dropped, and a scheduled retry for an
 * abandoned video is cancelled.
 */

;(() => {
  const NS = self.__SBSKIP__;
  let token = 0;
  let watch = null;
  let playerWait = null;
  let retryTimer = null;
  let stampVersion = 0;
  const MAX_RETRIES = 3;

  /**
   * Publish the enforced decision only for a bound player. A failed write
   * invalidates its predecessor unless a newer decision already superseded it.
   * @param {string} videoId
   * @param {boolean|null} whitelisted - null clears the decision.
   * @returns {Promise<void>}
   */
  async function writeWlRecord(videoId, whitelisted) {
    if (!NS.contextAlive()) return;
    const version = ++stampVersion;
    const key = NS.STORAGE.WL_PREFIX + videoId;
    if (whitelisted !== null) {
      try {
        await chrome.storage.local.set({ [key]: { videoId, whitelisted, fetchedAt: Date.now() } });
        return;
      } catch (error) {
        if (version !== stampVersion || !NS.contextAlive()) return;
        NS.log("wl-record write error", error);
      }
    }
    try {
      await chrome.storage.local.remove(key);
    } catch { /* a storage outage must not stop playback */ }
  }

  /**
   * Bind both consumers to the player present NOW. A previously observed
   * element may have been replaced while segments or settings were loading.
   * @param {boolean} [force] - apply new data even if the player is unchanged.
   */
  function bindPlayer(force = false) {
    if (!watch || !watch.segments) return;
    // A missing list means a live storage read failed. Do not bind a player
    // until the list is known, even if a previous player was allowed to skip.
    const video = watch.whitelist ? NS.videoTarget.current() : null;
    const channel = video && watch.whitelist.length ? NS.channel.current() : null;
    const whitelisted = !!(channel && watch.whitelist.includes(channel));
    const previous = watch.video;
    if (!force && previous === video && watch.whitelisted === whitelisted) return;
    if (previous && previous !== video) NS.skipNotice.clear();
    watch.video = video;
    watch.whitelisted = whitelisted;
    NS.skipEngine.apply(video, watch.segments, { whitelisted });
    NS.timelineMarkers.render(video, watch.segments, { whitelisted });
    if (video) writeWlRecord(watch.videoId, whitelisted);
    else if (previous) writeWlRecord(watch.videoId, null);
  }

  /**
   * Load segments for a new watch navigation or retry the current request.
   * @param {string|null} videoId
   * @param {number} [attempt=0]
   * @returns {Promise<void>}
   */
  async function onVideo(videoId, attempt = 0) {
    const myToken = ++token;
    const isCurrent = () => myToken === token;
    playerWait?.abort();
    clearTimeout(retryTimer);

    // Invalidate both consumers synchronously on navigation. Same-video
    // refreshes keep the last valid data in service during the await.
    if (!videoId || videoId !== watch?.videoId) {
      NS.skipEngine.clear();
      NS.timelineMarkers.clear();
      NS.skipNotice.clear();
      watch = null;
      if (!videoId) return;
      watch = {
        videoId, video: null, segments: null, whitelist: undefined,
        cacheVersion: 0, cacheSince: Date.now(), needsSegments: true
      };
      writeWlRecord(videoId, null);
    }

    const wait = new AbortController();
    playerWait = wait;
    const { cacheVersion, whitelist: initialList } = watch;
    try {
      const [resp, whitelist] = await Promise.all([
        attempt && !watch.needsSegments ? null : NS.getSegments(videoId, { isCurrent }),
        initialList ?? NS.settings.whitelist().catch(() => null),
        NS.videoTarget.waitFor(15000, wait.signal)
      ]);
      if (!isCurrent()) return;

      // Storage changes during the await supersede their earlier snapshots.
      const refreshed = cacheVersion !== watch.cacheVersion;
      if (!refreshed && resp) watch.segments = resp.ok ? resp.segments || [] : [];
      if (watch.whitelist === initialList) watch.whitelist = whitelist;
      bindPlayer(true);

      watch.needsSegments = !refreshed && !!resp && (resp.status === "error" ||
        (resp.ok === false && resp.error !== "bad videoId" && resp.error !== "context invalidated"));
      if ((!watch.whitelist || watch.needsSegments) &&
          attempt < MAX_RETRIES && NS.contextAlive()) {
        retryTimer = setTimeout(() => {
          if (isCurrent() && (!watch.whitelist || watch.needsSegments) && NS.contextAlive()) {
            onVideo(videoId, attempt + 1);
          }
        }, 45000 * (attempt + 1));
      }
    } catch (err) {
      if (!isCurrent()) return;
      watch.whitelist = null;
      bindPlayer();
      NS.log("onVideo error", err);
    } finally {
      wait.abort();
      if (isCurrent()) playerWait = null;
    }
  }

  // Live re-apply when the user toggles settings in the popup/options.
  NS.onSettingsChanged = () => {
    NS.skipEngine.reapply();
    NS.timelineMarkers.reapply();
  };

  // Apply the event's list immediately without another storage or worker trip.
  NS.onWhitelistChanged = (list) => {
    if (!watch) return;
    watch.whitelist = Array.isArray(list) ? list : null;
    if (watch.whitelist && !watch.needsSegments) clearTimeout(retryTimer);
    bindPlayer();
  };

  /** Mirror shared/videoCache.js for local writes delivered to the classic tree. */
  function isSkipSegment(s) {
    return !!s && typeof s.category === "string" && Object.hasOwn(NS.DEFAULTS.categories, s.category) &&
      Number.isFinite(s.start) && s.start >= 0 && Number.isFinite(s.end) && s.end > s.start;
  }

  /** Only a successful, newly written result can replace live data. */
  NS.onSegmentCacheChanged = (entry) => {
    if (!watch || entry.videoId !== watch.videoId) return;
    const { status, segments, fetchedAt } = entry;
    if (!Number.isFinite(fetchedAt) || fetchedAt < watch.cacheSince || fetchedAt > Date.now()) return;
    if (!Array.isArray(segments) || status !== (segments.length ? "found" : "empty")) return;
    if (!segments.every(isSkipSegment)) return;

    watch.cacheSince = fetchedAt;
    watch.cacheVersion++;
    watch.needsSegments = false;
    if (watch.whitelist) clearTimeout(retryTimer);
    // Our own worker write may be delivered before or after sendResponse.
    // Let the pending load bind once, and ignore equal data after binding.
    const old = watch.segments;
    if (old && old.length === segments.length && old.every((s, i) =>
      s.start === segments[i].start && s.end === segments[i].end && s.category === segments[i].category
    )) return;
    watch.segments = segments;
    if (!playerWait) bindPlayer(true);
  };

  // Start navigation watching even if the initial settings load fails — the
  // settings client falls back to defaults — so the tab is never left inert.
  NS.settings
    .load()
    .catch(() => {})
    .then(() => NS.navigation.start(onVideo, bindPlayer));
})();
