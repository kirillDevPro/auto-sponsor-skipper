/**
 * background/skipStats.js — sole writer of the local skip totals. Each tab
 * deposits a signed duration under its own key. One queue orders those changes
 * with resets, and a cold worker can recover unfinished work from storage.
 */

import {
  STATS_KEY, STATS_GENERATION_KEY, STATS_PENDING_PREFIX, STATS_RECEIPT_PREFIX
} from "../shared/categories.js";

const SESSION_KEY = "skipStatsStarted";
const UNDO_SUFFIX = "_undo";

let tail = Promise.resolve();
let recover = true;

/** Wait for the previous write, including a failed one, before reading storage. */
function serialize(operation) {
  const result = tail.then(operation);
  tail = result.catch(() => {});
  return result;
}

/** Use the key-only API when available, including for large video caches. */
async function localKeys() {
  const local = chrome.storage.local;
  return local.getKeys ? local.getKeys() : Object.keys(await local.get(null));
}

/**
 * A closed tab may have left its receipt behind. Only a new browser session
 * invalidates all old tabs, a worker restart alone does not. Protect in-flight
 * pairs, including an Undo awaiting recovery after a browser crash.
 */
async function cleanOrphans(keys) {
  const session = chrome.storage.session;
  if (!session || (await session.get(SESSION_KEY))[SESSION_KEY]) return;
  await session.set({ [SESSION_KEY]: true });
  const all = new Set(keys);
  const stale = keys.filter((key) => {
    if (!key.startsWith(STATS_RECEIPT_PREFIX)) return false;
    const original = key.slice(STATS_RECEIPT_PREFIX.length);
    return !all.has(original) && !all.has(original + UNDO_SUFFIX);
  });
  if (stale.length) await chrome.storage.local.remove(stale);
}

/** Commit totals and retire the consumed values in the same storage write. */
async function apply(keys) {
  const local = chrome.storage.local;
  if (recover) {
    // Scan on startup or after a failure, never for every skip.
    const all = await localKeys();
    await cleanOrphans(all).catch(() => {});
    keys = all.filter((key) => key.startsWith(STATS_PENDING_PREFIX));
  }
  if (!keys.length) return;
  // If the Undo notification arrives first, pick up its original in the same
  // read. Sort so each credit precedes its Undo even during cold recovery.
  const pending = new Set(keys);
  const receipts = new Map();
  for (const key of keys) {
    if (!key.endsWith(UNDO_SUFFIX)) continue;
    const original = key.slice(0, -UNDO_SUFFIX.length);
    pending.add(original);
    receipts.set(key, STATS_RECEIPT_PREFIX + original);
  }
  keys = [...pending].sort();
  const data = await local.get([STATS_KEY, STATS_GENERATION_KEY, ...keys, ...receipts.values()]);
  const generation = data[STATS_GENERATION_KEY] ?? null;
  const stats = data[STATS_KEY];
  let count = Number.isSafeInteger(stats?.count) && stats.count > 0 ? stats.count : 0;
  let seconds = Number.isFinite(stats?.seconds) && stats.seconds > 0 ? stats.seconds : 0;
  const changes = {};
  for (const key of keys) {
    const item = data[key];
    if (item == null) continue;
    changes[key] = null;
    if (!Number.isFinite(item.seconds) || !item.seconds || (item.seconds < 0) !== receipts.has(key)) continue;
    // A tab may still be waiting for the reset notification. Only then do
    // we need to compare the original seek time with the reset boundary.
    if (item.generation !== generation &&
        !(Number.isFinite(generation) && Number.isFinite(item.skippedAt) && item.skippedAt > generation)) continue;
    if (item.seconds < 0 && item.unconfirmed !== false && data[receipts.get(key)] !== true) continue;
    count += Math.sign(item.seconds);
    seconds += item.seconds;
  }
  if (Object.keys(changes).length) {
    changes[STATS_KEY] = {
      count: Math.max(0, count),
      seconds: count > 0 ? Math.max(0, seconds) : 0
    };
    await local.set(changes);
  }
  // An interruption here leaves nulls, never a second application of a skip.
  const retired = [...keys, ...receipts.values()].filter((key) => Object.hasOwn(data, key));
  if (retired.length) await local.remove(retired);
}

/** A failed write leaves pending data for the next event or worker restart. */
function schedule(keys) {
  return serialize(async () => {
    try {
      await apply(keys);
      recover = false;
    } catch (error) {
      recover = true;
      console.debug("[AutoSponsorSkipper] statistics update deferred", error);
    }
  });
}

/** Register synchronously so a change can wake a suspended worker. */
export function registerSkipStats() {
  chrome.storage.local.onChanged.addListener((changes) => {
    const keys = Object.keys(changes).filter((key) =>
      key.startsWith(STATS_PENDING_PREFIX) && changes[key].newValue != null
    );
    if (keys.length) schedule(keys);
  });
  return schedule([]);
}

/** Invalidate all earlier Undo actions, even ones in another tab. */
export function resetSkipStats() {
  return serialize(async () => {
    const earlier = (await localKeys().catch(() => [])).filter((key) => key.startsWith(STATS_RECEIPT_PREFIX));
    await chrome.storage.local.set({
      [STATS_KEY]: { count: 0, seconds: 0 },
      // Include credits from any recovery that ran while Reset was queued.
      [STATS_GENERATION_KEY]: performance.timeOrigin + performance.now()
    });
    if (earlier.length) await chrome.storage.local.remove(earlier).catch(() => {});
  });
}
