/**
 * background/segmentService.js — orchestrates the cache-then-fetch flow for one
 * video: return a fresh cache hit, else fetch, cache, and return.
 *
 * A fetch failure is cached as a short-lived "error" (TTL_MS.error) so we back
 * off briefly, and returned as { status:"error" } so the content script can
 * schedule its own retry once that TTL lapses — a transient blip therefore
 * self-heals without the user having to navigate or reload.
 *
 * `inFlight` coalesces concurrent requests for the same videoId (e.g. two tabs
 * on the same video) starting with the cache lookup. It is a pure optimization,
 * NOT durable state: if the worker is suspended mid-flight the map is lost and
 * the next request simply refetches, so the worker stays effectively stateless.
 */

import { getCached, setCached } from "./cache.js";
import { fetchSegments } from "./sponsorBlockApi.js";

/** videoId -> in-flight Promise, deduplicating concurrent reads and fetches. */
const inFlight = new Map();

/**
 * A storage failure never changes the result of a network request. In
 * particular, do not overwrite a successful response with a cached error.
 * @param {string} videoId
 * @returns {Promise<{ status: "found"|"empty"|"error", segments: object[] }>}
 */
async function loadSegments(videoId) {
  let readFailed = false;
  try {
    const cached = await getCached(videoId, Date.now());
    if (cached) return { status: cached.status, segments: cached.segments };
  } catch (error) {
    readFailed = true;
    console.debug("[AutoSponsorSkipper] cache read error", error);
  }

  let result;
  try {
    result = await fetchSegments(videoId);
  } catch {
    result = { status: "error", segments: [] };
    if (readFailed) {
      // We never established a cache miss. The API failure must not overwrite
      // a working entry. Give storage one chance to recover while offline.
      try {
        const cached = await getCached(videoId, Date.now());
        if (cached) return { status: cached.status, segments: cached.segments };
      } catch {
        return result;
      }
    }
  }

  try {
    await setCached(videoId, result.status, result.segments, Date.now());
  } catch (error) {
    console.debug("[AutoSponsorSkipper] cache write error", error);
  }
  return result;
}

/**
 * Share a single lookup until it settles. A late cache miss from another
 * caller cannot start a second request after the first has already finished.
 * @param {string} videoId
 * @returns {ReturnType<typeof loadSegments>}
 */
export function getSegments(videoId) {
  if (!inFlight.has(videoId)) {
    const request = loadSegments(videoId).finally(() => inFlight.delete(videoId));
    inFlight.set(videoId, request);
  }
  return inFlight.get(videoId);
}
