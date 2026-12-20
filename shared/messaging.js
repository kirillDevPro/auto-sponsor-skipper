/**
 * shared/messaging.js — messages between extension clients and the service worker.
 *
 * The classic content tree mirrors only its own message types in content/config.js.
 */

/** Request type: content/popup → SW, "fetch skip segments for this videoId". */
export const MSG_GET_SEGMENTS = "GET_SEGMENTS";

/** Options page → SW. Only extension pages can request a reset. */
export const MSG_RESET_STATS = "RESET_STATS";

/** Accept only a YouTube video ID. Mirrored by the classic navigation parser. */
export function isVideoId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{11}$/.test(value);
}
