/**
 * content/swClient.js — messaging bridge to the stateless service worker.
 *
 * Wraps chrome.runtime.sendMessage with retry + backoff. A suspended MV3 worker
 * is woken by the message itself; if a wake genuinely fails (undefined response
 * or chrome.runtime.lastError) we retry a few times before giving up. An
 * orphaned content script short-circuits before messaging, because every
 * chrome.* call would throw after the extension context is invalidated.
 */

;(() => {
  const NS = self.__SBSKIP__;

  /** Per-attempt cap: if the SW accepts the message but never responds, don't hang. */
  const ATTEMPT_TIMEOUT_MS = 10000;

  /**
   * Send one runtime message attempt.
   * @param {object} msg - message payload sent to the service worker.
   * @returns {Promise<object>} service-worker response, or an {ok:false} error.
   * @sideEffects Sends a chrome.runtime message and starts a per-attempt timer.
   */
  function sendOnce(msg) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      // Guard against a SW that holds the channel open but never calls
      // sendResponse (terminated mid-handling): resolve as a retryable error.
      const timer = setTimeout(() => done({ ok: false, error: "timeout" }), ATTEMPT_TIMEOUT_MS);
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          clearTimeout(timer);
          try {
            const error = chrome.runtime.lastError;
            if (error) done({ ok: false, error: error.message });
            else done(resp ?? { ok: false, error: "no response" });
          } catch {
            done({ ok: false, error: "context invalidated" });
          }
        });
      } catch (e) {
        clearTimeout(timer);
        done({ ok: false, error: String((e && e.message) || e) });
      }
    });
  }

  /**
   * Request segments for a video, retrying transport failures with backoff.
   * @param {string} videoId
   * @param {{attempts?: number, isCurrent?: () => boolean}} [opts]
   * @returns {Promise<{ok:boolean, status?:string, segments?:object[], error?:string}>}
   */
  NS.getSegments = async function (videoId, { attempts = 4, isCurrent = () => true } = {}) {
    let delay = 300;
    for (let i = 0; i < attempts; i++) {
      if (!isCurrent() || !NS.contextAlive()) break;
      const resp = await sendOnce({ type: NS.MSG.GET_SEGMENTS, videoId });
      if (resp.ok || resp.error === "bad videoId" || resp.error === "context invalidated") return resp;
      if (i + 1 >= attempts || !isCurrent() || !NS.contextAlive()) break;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 3000);
    }
    const error = NS.contextAlive() ? "service worker unreachable" : "context invalidated";
    return { ok: false, error, segments: [] };
  };
})();
