/**
 * content/videoTarget.js — locates the page's HTML5 <video> element, waiting
 * for it via a MutationObserver when it isn't present yet (it can lag behind an
 * SPA navigation, or be remounted between videos). Returns null after a timeout
 * rather than hanging forever.
 */

;(() => {
  const NS = self.__SBSKIP__;

  // Preview players also contain videos. Prefer the actual watch player
  // even when a preview earlier in the document has the main-video class.
  function findVideo() {
    const player = document.getElementById("movie_player");
    if (player) return player.querySelector("video.html5-main-video") || player.querySelector("video");
    return document.getElementById("player")?.querySelector("video.html5-main-video") || null;
  }

  NS.videoTarget = {
    current: findVideo,
    /**
     * @param {number} [timeoutMs]
     * @param {AbortSignal} [signal] - disconnect an abandoned navigation's observer.
     * @returns {Promise<HTMLVideoElement|null>}
     */
    waitFor(timeoutMs = 15000, signal) {
      if (signal?.aborted) return Promise.resolve(null);
      const existing = findVideo();
      if (existing) return Promise.resolve(existing);

      return new Promise((resolve) => {
        const cancel = () => finish(null);
        const finish = (el) => {
          obs.disconnect();
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          resolve(el);
        };
        const obs = new MutationObserver(() => {
          const v = findVideo();
          if (v) finish(v);
        });
        obs.observe(document.documentElement, { childList: true, subtree: true });
        const timer = setTimeout(() => finish(findVideo()), timeoutMs);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    }
  };
})();
