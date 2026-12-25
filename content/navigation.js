/**
 * content/navigation.js — detects the current watch videoId and when it
 * changes. YouTube is a single-page app: navigating between videos updates the
 * URL via the History API and fires no fresh document load.
 *
 * Source of truth = the `v` query param of a /watch URL (a stable, documented
 * contract). YouTube's internal `yt-navigate-finish` event and `popstate` are
 * treated only as fast triggers to re-read that URL; a low-frequency poll is
 * the safety net if the undocumented event ever stops firing.
 */

;(() => {
  const NS = self.__SBSKIP__;

  /** @returns {string|null} the current watch videoId, or null off a watch page. */
  function parseVideoId() {
    if (location.pathname !== "/watch") return null;
    const v = new URLSearchParams(location.search).get("v");
    // Keep in sync with shared/messaging.js isVideoId (tests/messaging.test.mjs).
    return v && /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
  }

  let currentId = null;
  let onVideo = null;
  let onRefresh = null;
  // Per player element, the watch page video whose URL was open when it last
  // loaded media. Null or missing when unknown, for example in the miniplayer.
  const loadedIds = new WeakMap();

  function check() {
    const id = parseVideoId();
    if (id !== currentId) {
      currentId = id;
      // Fire on EVERY change, including id === null (left the watch page), so
      // the orchestrator can clear stale segments and cancel pending retries.
      if (typeof onVideo === "function") onVideo(id);
    } else if (id && onRefresh) {
      // The URL can stay put while YouTube replaces the player or its owner.
      onRefresh();
    }
  }

  /** The URL changes first, so newly loaded media belongs to the current one. */
  function onMetadata(event) {
    loadedIds.set(event.target, parseVideoId());
    check();
  }

  NS.navigation = {
    /**
     * Begin watching for video changes.
     * @param {(videoId: string|null) => void} callback
     * @param {() => void} [refresh] - same-video check.
     */
    start(callback, refresh) {
      onVideo = callback;
      onRefresh = refresh;
      document.addEventListener("yt-navigate-finish", check, true);
      document.addEventListener("loadedmetadata", onMetadata, true);
      window.addEventListener("popstate", check, true);
      setInterval(check, 1000); // safety net — source of truth is the URL
      const video = NS.videoTarget.current();
      if (video?.readyState > 0) loadedIds.set(video, parseVideoId());
      check(); // initial page
    },
    /**
     * True while the player still holds the previous video. An in-page
     * navigation changes the URL before the player loads the new one.
     * @param {HTMLVideoElement} video
     * @returns {boolean}
     */
    isMediaPending(video) {
      const loadedId = loadedIds.get(video);
      return !!loadedId && loadedId !== currentId;
    },
    currentVideoId() {
      return currentId;
    }
  };
})();
