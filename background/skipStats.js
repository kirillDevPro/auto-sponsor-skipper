/**
 * background/skipStats.js — sole writer of the local skip totals. Each tab
 * deposits a signed duration under its own key. One queue orders those changes
 * with resets, and a cold worker can recover unfinished work from storage.
 */

import { STATS_KEY, STATS_GENERATION_KEY, STATS_PENDING_PREFIX } from "../shared/categories.js";

// Only needed when Undo arrives before the tab has heard that its write
// succeeded. Bound the receipts to anonymous keys, never videos or durations.
const RECEIPTS_KEY = "skipStatsReceipts";
const RECEIPT_LIMIT = 64;
const UNDO_SUFFIX = "_undo";

let tail = Promise.resolve();
let recover = true;

/** Wait for the previous write, including a failed one, before reading storage. */
function serialize(operation) {
  const result = tail.then(operation);
  tail = result.catch(() => {});
  return result;
}

/** Commit totals and retire the consumed values in the same storage write. */
async function apply(keys) {
  const local = chrome.storage.local;
  if (recover) {
    // Scan on startup or after a failure, never for every skip.
    const all = local.getKeys ? await local.getKeys() : Object.keys(await local.get(null));
    keys = all.filter((key) => key.startsWith(STATS_PENDING_PREFIX));
  }
  if (!keys.length) return;
  // If the Undo notification arrives first, pick up its original in the same
  // read. Sort so each credit precedes its Undo even during cold recovery.
  const pending = new Set(keys);
  for (const key of keys) {
    if (key.endsWith(UNDO_SUFFIX)) pending.add(key.slice(0, -UNDO_SUFFIX.length));
  }
  keys = [...pending].sort();
  const data = await local.get([STATS_KEY, STATS_GENERATION_KEY, RECEIPTS_KEY, ...keys]);
  const generation = data[STATS_GENERATION_KEY] ?? null;
  const recent = data[RECEIPTS_KEY];
  const receipts = new Set(Array.isArray(recent) ? recent : []);
  const stats = data[STATS_KEY];
  let count = Number.isSafeInteger(stats?.count) && stats.count > 0 ? stats.count : 0;
  let seconds = Number.isFinite(stats?.seconds) && stats.seconds > 0 ? stats.seconds : 0;
  const changes = {};
  for (const key of keys) {
    const item = data[key];
    if (item == null) continue;
    changes[key] = null;
    if (!Number.isFinite(item.seconds) || !item.seconds || (item.seconds < 0) !== key.endsWith(UNDO_SUFFIX)) continue;
    // A tab may still be waiting for the reset notification. Only then do
    // we need to compare the original seek time with the reset boundary.
    if (item.generation !== generation &&
        !(Number.isFinite(generation) && Number.isFinite(item.skippedAt) && item.skippedAt > generation)) continue;
    if (item.seconds > 0) {
      receipts.add(key);
    } else {
      const credited = receipts.delete(key.slice(0, -UNDO_SUFFIX.length));
      if (item.unconfirmed !== false && !credited) continue;
    }
    count += Math.sign(item.seconds);
    seconds += item.seconds;
  }
  if (Object.keys(changes).length) {
    changes[RECEIPTS_KEY] = [...receipts].slice(-RECEIPT_LIMIT);
    changes[STATS_KEY] = {
      count: Math.max(0, count),
      seconds: count > 0 ? Math.max(0, seconds) : 0
    };
    await local.set(changes);
  }
  // An interruption here leaves nulls, never a second application of a skip.
  const retired = keys.filter((key) => Object.hasOwn(data, key));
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
  return serialize(() => chrome.storage.local.set({
    [STATS_KEY]: { count: 0, seconds: 0 },
    [RECEIPTS_KEY]: [],
    // A preceding recovery may still credit skips while Reset is queued.
    // All those credits and their Undo actions belong before this boundary.
    [STATS_GENERATION_KEY]: performance.timeOrigin + performance.now()
  }));
}
