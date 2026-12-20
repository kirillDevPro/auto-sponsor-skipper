/**
 * background/messageHandler.js — the single runtime.onMessage entry point.
 *
 * The listener is intentionally NON-async: an async listener returns a Promise,
 * which Chrome does not reliably treat as "keep the response channel open,"
 * dropping responses on some versions. Instead we start the async work, call
 * sendResponse from its continuation, and synchronously `return true` to hold
 * the channel open. A message that is not ours returns nothing (no channel).
 */

import { getSegments } from "./segmentService.js";
import { resetSkipStats } from "./skipStats.js";
import { isVideoId, MSG_GET_SEGMENTS, MSG_RESET_STATS } from "../shared/messaging.js";

/** Register the message handler once at service-worker startup. */
export function registerMessageHandler() {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === MSG_RESET_STATS) {
      if (sender?.id !== chrome.runtime.id || sender?.origin !== "chrome-extension://" + chrome.runtime.id) {
        sendResponse({ ok: false });
        return;
      }
      resetSkipStats().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    }
    if (msg.type !== MSG_GET_SEGMENTS) return; // not ours

    const videoId = msg.videoId;
    if (!isVideoId(videoId)) {
      sendResponse({ ok: false, videoId, error: "bad videoId" });
      return; // synchronous response; channel already answered
    }

    getSegments(videoId)
      .then(({ status, segments }) =>
        sendResponse({ ok: true, videoId, status, segments })
      )
      .catch((err) =>
        sendResponse({ ok: false, videoId, error: String((err && err.message) || err) })
      );

    return true; // keep the channel open for the async sendResponse
  });
}
