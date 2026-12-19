/**
 * background/cache.js — per-video segment cache in chrome.storage.local.
 *
 * One key per video (CACHE_PREFIX + videoId) so a write never rewrites a giant
 * blob. TTL is evaluated at read time by status (found / empty / error). On
 * write, we prune each per-video key group (the segment cache AND the content
 * script's whitelist-decision records) oldest-first by fetchedAt when it exceeds
 * CACHE_MAX_ENTRIES — keeping storage well under the 10 MB local limit without
 * needing the `unlimitedStorage` permission. The service worker owns this one
 * best-effort prune pass; the content script writes sbwl_ but never prunes (it
 * would race across tabs), so the cap is EVENTUAL — enforced by a later successful
 * prune pass during a segment fetch. Each prefix has its own cap. The worker
 * batches their removals in a single best-effort storage call.
 */

import { CACHE_MAX_ENTRIES } from "./constants.js";
import { CACHE_PREFIX, WL_PREFIX, cacheKey, isFresh } from "../shared/videoCache.js";

/**
 * @typedef {{ videoId: string, fetchedAt: number,
 *   status: "found"|"empty"|"error", segments: object[] }} CacheEntry
 */

/**
 * Read a fresh (non-expired) cache entry, or null if missing/stale.
 * @param {string} videoId
 * @param {number} now - current epoch ms (injected for testability).
 * @returns {Promise<CacheEntry|null>}
 */
export async function getCached(videoId, now) {
  const k = cacheKey(videoId);
  const obj = await chrome.storage.local.get(k);
  return isFresh(obj[k], videoId, now) ? obj[k] : null;
}

/**
 * Write a cache entry and prune if over capacity.
 * @param {string} videoId
 * @param {"found"|"empty"|"error"} status
 * @param {object[]} segments
 * @param {number} now - current epoch ms.
 * @returns {Promise<CacheEntry>}
 */
export async function setCached(videoId, status, segments, now) {
  const entry = { videoId, fetchedAt: now, status, segments: segments || [] };
  await chrome.storage.local.set({ [cacheKey(videoId)]: entry });
  await schedulePrune();
  return entry;
}

// Writes completed before a scan starts share its snapshot. A write arriving
// during the scan queues one follow-up, never another concurrent full scan.
// Suspension can discard this optimization: the next write always checks the cap.
let pruneTail = Promise.resolve();
let pruneQueued = false;

/** @returns {Promise<void>} Best-effort maintenance covering this write. */
function schedulePrune() {
  if (!pruneQueued) {
    pruneQueued = true;
    pruneTail = pruneTail.then(async () => {
      pruneQueued = false;
      try {
        await pruneIfNeeded();
      } catch (error) {
        console.debug("[AutoSponsorSkipper] cache prune error", error);
      }
    });
  }
  return pruneTail;
}

/**
 * List keys first, then read only groups over capacity. On older browsers
 * reuse the values from the initial full scan. Before removing anything,
 * re-read only the excess keys: another tab may have refreshed them.
 * @param {boolean} [retry] - allow one new snapshot if candidates changed.
 * @returns {Promise<void>}
 */
async function pruneIfNeeded(retry = true) {
  const local = chrome.storage.local;
  const snapshot = typeof local.getKeys === "function" ? null : await local.get(null);
  const allKeys = snapshot ? Object.keys(snapshot) : await local.getKeys();
  if (allKeys.length <= CACHE_MAX_ENTRIES) return;
  const groups = [CACHE_PREFIX, WL_PREFIX]
    .map((prefix) => allKeys.filter((key) => key.startsWith(prefix)))
    .filter((keys) => keys.length > CACHE_MAX_ENTRIES);
  if (!groups.length) return;
  const values = snapshot ?? await local.get(groups.flat());
  const candidates = groups.flatMap((keys) => oldestKeys(keys, values));
  const current = await local.get(candidates);
  const unchanged = candidates.filter((key) =>
    key in current && entryTime(current[key]) === entryTime(values[key])
  );
  if (unchanged.length) await local.remove(unchanged);
  // Storage offers no conditional remove. Bound retries under continuous churn
  // and leave a new snapshot to the next write if there is already one queued.
  if (retry && unchanged.length < candidates.length && !pruneQueued) {
    await pruneIfNeeded(false);
  }
}

/** Use the same numeric timestamp for sorting and comparing storage snapshots. */
function entryTime(entry) {
  return Number.isFinite(entry?.fetchedAt) ? entry.fetchedAt : 0;
}

/**
 * Pick the excess keys of one prefix group, oldest first. Missing or invalid
 * timestamps sort as zero so malformed records go before valid ones.
 * @param {string[]} keys - the keys in this prefix group.
 * @param {object} all - values for these keys, possibly from the fallback snapshot.
 * @returns {string[]}
 */
function oldestKeys(keys, all) {
  const sorted = keys
    .map((k) => ({ k, at: entryTime(all[k]) }))
    .sort((a, b) => a.at - b.at);
  return sorted.slice(0, keys.length - CACHE_MAX_ENTRIES).map((x) => x.k);
}
