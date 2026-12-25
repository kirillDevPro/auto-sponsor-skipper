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
  let ownerTimer = null;
  const pendingStamps = new Map();
  const MAX_RETRIES = 3;
  // The owner link renders after the player, and an in-page navigation shows the
  // previous video's owner until then. A non-empty whitelist waits this long
  // after navigation before a pending owner fails open. The same limit applies
  // while the player still holds the previous video.
  const OWNER_WAIT_MS = 5000;
  const OWNER_RECHECK_MS = 250;

  /**
   * Publish the enforced decision only for a bound player. A failed write
   * invalidates its predecessor unless a newer decision already superseded it.
   * @param {boolean|null} whitelisted - null clears the decision.
   * @returns {Promise<void>}
   */
  async function writeWlRecord(whitelisted) {
    if (!NS.contextAlive()) return;
    const state = watch;
    const { videoId } = state;
    state.stampFailed = false;
    const key = NS.STORAGE.WL_PREFIX + videoId;
    if (whitelisted === null) {
      pendingStamps.delete(key);
    } else {
      const stamp = { videoId, whitelisted, fetchedAt: Date.now() };
      pendingStamps.set(key, stamp);
      try {
        await chrome.storage.local.set({ [key]: stamp });
        return;
      } catch (error) {
        if (pendingStamps.get(key) !== stamp || !NS.contextAlive()) return;
        state.stampFailed = true;
        NS.log("wl-record write error", error);
      } finally {
        if (pendingStamps.get(key) === stamp) pendingStamps.delete(key);
      }
    }
    try {
      await chrome.storage.local.remove(key);
    } catch { /* a storage outage must not stop playback */ }
  }

  /**
   * Bind both consumers to the player present NOW. A previously observed
   * element may have been replaced while segments or settings were loading.
   * @param {boolean} [retryStamp] - allow a failed publication to recover on
   *   a data change without hammering storage on the periodic player check.
   */
  function bindPlayer(retryStamp = false) {
    if (!watch || !watch.segments || watch.whitelist === undefined) return;
    // A missing list means a live storage read failed. Do not bind a player
    // until the list is known, even if a previous player was allowed to skip.
    let video = watch.whitelist ? NS.videoTarget.current() : null;
    const whitelisted = !!(video && watch.whitelist.length &&
      NS.channel.isWhitelisted(watch.whitelist, watch.videoId));
    clearTimeout(ownerTimer);
    // Only the first binding waits; a bound player keeps its enforcement and Undo.
    if (video && !watch.video && Date.now() - watch.startedAt < OWNER_WAIT_MS && (NS.navigation.isMediaPending(video) ||
        (!whitelisted && watch.whitelist.length && NS.channel.isPending(watch.videoId)))) {
      video = null;
      ownerTimer = setTimeout(() => bindPlayer(), OWNER_RECHECK_MS);
    }
    const previous = watch.video;
    if (previous === video && watch.whitelisted === whitelisted && watch.applied === watch.segments) {
      if (video && retryStamp && watch.stampFailed) writeWlRecord(whitelisted);
      return;
    }
    if (previous && previous !== video) NS.skipNotice.clear();
    watch.video = video;
    watch.whitelisted = whitelisted;
    watch.applied = watch.segments;
    NS.skipEngine.apply(video, watch.segments, { whitelisted });
    NS.timelineMarkers.render(video, watch.segments, { whitelisted });
    if (video) writeWlRecord(whitelisted);
    else if (previous) writeWlRecord(null);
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
      clearTimeout(ownerTimer);
      watch = null;
      if (!videoId) return;
      watch = {
        videoId, video: null, segments: null, whitelist: undefined,
        listVersion: 0, cacheVersion: 0, cacheSince: Date.now(), startedAt: Date.now(), needsSegments: true
      };
      writeWlRecord(null);
    }

    const wait = new AbortController();
    playerWait = wait;
    const { cacheVersion, listVersion } = watch;
    try {
      const [resp, whitelist] = await Promise.all([
        attempt && !watch.needsSegments ? null : NS.getSegments(videoId, { isCurrent }),
        watch.whitelist ?? NS.settings.whitelist().catch(() => null),
        NS.videoTarget.waitFor(15000, wait.signal)
      ]);
      if (!isCurrent()) return;

      // Storage changes during the await supersede their earlier snapshots.
      const refreshed = cacheVersion !== watch.cacheVersion;
      if (!refreshed && resp) watch.segments = resp.ok ? resp.segments || [] : [];
      if (watch.listVersion === listVersion) watch.whitelist = whitelist;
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
    watch.listVersion++;
    watch.whitelist = Array.isArray(list) ? list : null;
    if (watch.whitelist && !watch.needsSegments) clearTimeout(retryTimer);
    bindPlayer(true);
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
    const same = old && old.length === segments.length && old.every((s, i) =>
      s.start === segments[i].start && s.end === segments[i].end && s.category === segments[i].category
    );
    if (!same) watch.segments = segments;
    if (!playerWait) bindPlayer(true);
  };

  // Start navigation watching even if the initial settings load fails — the
  // settings client falls back to defaults — so the tab is never left inert.
  NS.settings
    .load()
    .catch(() => {})
    .then(() => NS.navigation.start(onVideo, bindPlayer));
})();
