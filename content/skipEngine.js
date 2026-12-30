/**
 * content/skipEngine.js — the heart of the extension. Binds a `timeupdate`
 * listener to the <video> and seeks past any enabled skip segment.
 *
 * Design notes:
 * - Only the current player owns the timeupdate listener. A replaced player
 *   cannot act on the next video's segments, even if it is still playing.
 * - Never skips while an ad is playing (ad currentTime is unrelated).
 * - Skip history belongs to one watch navigation. Re-rendering markers or
 *   refreshing the same video must not undo the user's choice to watch a segment.
 * - After performing one seek we stop scanning and re-evaluate on the next
 *   timeupdate from the new position, so overlapping segments can't seek
 *   backward using a now-stale currentTime.
 * - The seek target is clamped just below the video duration, so a sponsor that
 *   runs to the very end is still skipped (the video then ends naturally).
 * - After a skip, the optional skip notice receives the segment length and an
 *   Undo callback owned by this module: it seeks back, keeps the segment marked,
 *   and reverses stats.
 */

;(() => {
  const NS = self.__SBSKIP__;
  const { EPS, longestFrom } = NS.segmentFilter;

  let currentVideo = null;
  let activeSegments = [];
  let recentlySkipped = new Set();
  let currentRaw = [];
  let currentWhitelisted = false;

  /**
   * True while YouTube is showing an ad (its player marks itself).
   * @returns {boolean} true when an ad marker is present in the player DOM.
   * @sideEffects None.
   */
  function adPlaying() {
    return !!document.querySelector(
      ".ad-showing, .ytp-ad-player-overlay, .html5-video-player.ad-showing"
    );
  }

  /**
   * The active (to-skip) segments for the current video + settings + whitelist.
   * Uses the shared filter so this list always equals the drawn marker set.
   * @returns {object[]} normalized {start,end,category} segments to skip.
   * @sideEffects None.
   */
  function computeActive() {
    return NS.segmentFilter.filterActive(currentRaw, NS.settings.get(), currentWhitelisted);
  }

  /** Move the one timeupdate listener to the active player, or detach it. */
  function bindVideo(video) {
    if (video === currentVideo) return;
    if (currentVideo) currentVideo.removeEventListener("timeupdate", onTimeUpdate);
    currentVideo = video;
    if (video) video.addEventListener("timeupdate", onTimeUpdate);
  }

  /** Identify a segment in the skip history. */
  const keyOf = (seg) => seg.start + "-" + seg.end;

  /**
   * Remember a skip. It also jumped over the segments inside this one, such as
   * the same span under another category. They must not cut a replay short.
   * @param {object} seg - the skipped {start,end,category} segment.
   * @returns {void}
   * @sideEffects Extends the skip history.
   */
  function markSkipped(seg) {
    for (const s of activeSegments) {
      if (s.start >= seg.start - EPS && s.end - EPS <= seg.end) recentlySkipped.add(keyOf(s));
    }
  }

  /**
   * Seek past the first matching active segment for the timeupdate's video.
   * @param {Event} e - video timeupdate event.
   * @returns {void}
   * @sideEffects Seeks the video, records stats, and may show an Undo notice.
   */
  function onTimeUpdate(e) {
    const video = e.target;
    if (!activeSegments.length || video !== currentVideo || !video.isConnected) return;
    const t = video.currentTime;

    for (const reached of activeSegments) {
      if (!(t >= reached.start - EPS && t < reached.end - EPS)) continue;
      if (recentlySkipped.has(keyOf(reached))) continue;
      const seg = longestFrom(activeSegments.filter((s) => !recentlySkipped.has(keyOf(s))), reached);
      const dur = Number.isFinite(video.duration) ? video.duration : Infinity;
      const target = Math.min(seg.end, dur - 0.05);
      // Scanning the page for ad UI costs much more than checking timestamps.
      if (target <= t || adPlaying()) return;

      const len = seg.end - seg.start;
      video.currentTime = target;
      markSkipped(seg);
      const undoStats = NS.recordSkip(len);
      NS.log("skipped", seg.category, seg.start.toFixed(1), "->", seg.end.toFixed(1));
      if (NS.settings.get().showSkipNotice) {
        // clear() replaces the set on navigation, even if the player is reused.
        const history = recentlySkipped;
        NS.skipNotice.show({
          category: seg.category,
          length: len,
          onUndo() {
            if (history !== recentlySkipped || video !== currentVideo || !video.isConnected || adPlaying()) return;
            markSkipped(seg); // settings or data may have added segments since the skip
            video.currentTime = seg.start;
            undoStats();
          }
        });
      }
      break; // re-evaluate from the new position on the next timeupdate
    }
  }

  NS.skipEngine = {
    /**
     * Apply a video's segments and (re)bind the skip listener.
     * @param {HTMLVideoElement|null} video
     * @param {object[]} rawSegments - normalized {start,end,category}[]
     * @param {{whitelisted?: boolean}} [opts]
     * @returns {void}
     * @sideEffects Updates active segments and moves the listener if the player changed.
     */
    apply(video, rawSegments, opts = {}) {
      currentRaw = rawSegments || [];
      currentWhitelisted = !!opts.whitelisted;
      activeSegments = computeActive();
      bindVideo(video);
    },

    /**
     * Recompute the active list after a live content-relevant settings change.
     * @returns {void}
     * @sideEffects Updates the active list without discarding skip history.
     */
    reapply() {
      activeSegments = computeActive();
    },

    /**
     * Start a new watch navigation or leave the watch page.
     * @returns {void}
     * @sideEffects Resets active skip state.
     */
    clear() {
      bindVideo(null);
      currentRaw = [];
      currentWhitelisted = false;
      recentlySkipped = new Set();
      activeSegments = [];
    }
  };
})();
