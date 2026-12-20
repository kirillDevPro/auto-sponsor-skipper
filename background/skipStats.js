/**
 * background/skipStats.js — sole writer of the local skip totals. Each tab
 * deposits a signed duration under its own key. One queue orders those changes
 * with resets, and a cold worker can recover unfinished work from storage.
 */

import { STATS_KEY, STATS_GENERATION_KEY, STATS_PENDING_PREFIX } from "../shared/categories.js";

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
  const data = await local.get([STATS_KEY, STATS_GENERATION_KEY, ...keys]);
  const generation = data[STATS_GENERATION_KEY] ?? null;
  const stats = data[STATS_KEY];
  let count = Number.isSafeInteger(stats?.count) && stats.count > 0 ? stats.count : 0;
  let seconds = Number.isFinite(stats?.seconds) && stats.seconds > 0 ? stats.seconds : 0;
  const changes = {};
  for (const key of keys) {
    const item = data[key];
    if (item == null) continue;
    changes[key] = null;
    // Reset also invalidates older changes that were still in transit.
    if (item.generation !== generation || !Number.isFinite(item.seconds) || !item.seconds) continue;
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
  await local.remove(keys);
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
    [STATS_GENERATION_KEY]: crypto.randomUUID()
  }));
}
