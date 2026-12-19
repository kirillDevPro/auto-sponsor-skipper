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
  const MAX_RETRIES = 3;

  /**
   * Persist (or clear) the popup-facing whitelist decision for a video. Passing
   * `null` REMOVES the record so the popup falls back to "checking" instead of
   * trusting a now-stale decision. Fire-and-forget and context-guarded: an
   * asynchronous write rejection drops any prior record, while a synchronous
   * storage error or orphaned context is logged or ignored without stopping skips.
   * @param {string} videoId
   * @param {boolean|null} whitelisted - the enforced decision, or null to clear.
   * @returns {void}
   * @sideEffects Writes or removes one chrome.storage.local key.
   */
  function writeWlRecord(videoId, whitelisted) {
    if (!NS.contextAlive()) return;
    const key = NS.STORAGE.WL_PREFIX + videoId;
    const drop = () => {
      try {
        const r = chrome.storage.local.remove(key);
        if (r && typeof r.catch === "function") r.catch(() => {});
      } catch { /* orphaned context — nothing to clean up */ }
    };
    try {
      if (whitelisted === null) {
        drop();
        return;
      }
      const p = chrome.storage.local.set({ [key]: { videoId, whitelisted, fetchedAt: Date.now() } });
      // A failed stamp must not leave a prior (now-wrong) decision authoritative — even on
      // the same-video re-eval path, where the navigation invalidate did not run. Drop the
      // record on rejection so the popup falls back to "checking", never the opposite verdict.
      if (p && typeof p.catch === "function") p.catch(drop);
    } catch (e) {
      NS.log("wl-record write error", e);
    }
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
      watch = { videoId, video: null, segments: null, whitelist: null };
      writeWlRecord(videoId, null);
    }

    const wait = new AbortController();
    playerWait = wait;
    try {
      const [resp, whitelist] = await Promise.all([
        NS.getSegments(videoId, { isCurrent }),
        NS.settings.whitelist(),
        NS.videoTarget.waitFor(15000, wait.signal)
      ]);
      if (!isCurrent()) return;

      watch.segments = resp?.ok ? resp.segments || [] : [];
      watch.whitelist = whitelist;
      bindPlayer(true);

      const transientFailure = resp && (resp.status === "error" ||
        (resp.ok === false && resp.error !== "bad videoId" && resp.error !== "context invalidated"));
      if (transientFailure && attempt < MAX_RETRIES && NS.contextAlive()) {
        retryTimer = setTimeout(() => {
          if (isCurrent() && NS.contextAlive()) onVideo(videoId, attempt + 1);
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

  // Whitelist edits change whether the CURRENT channel is skipped, which
  // reapply() alone can't recompute — re-run the full flow for this video.
  NS.onWhitelistChanged = () => {
    const id = NS.navigation.currentVideoId();
    if (id) onVideo(id);
  };

  // Start navigation watching even if the initial settings load fails — the
  // settings client falls back to defaults — so the tab is never left inert.
  NS.settings
    .load()
    .catch(() => {})
    .then(() => NS.navigation.start(onVideo, bindPlayer));
})();
