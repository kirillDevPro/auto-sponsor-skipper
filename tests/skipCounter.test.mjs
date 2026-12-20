// Headless: real content, settings and worker code with independent tab
// contexts and controllable local storage. Run: node tests/skipCounter.test.mjs
import { readFileSync } from "node:fs";
import { registerMessageHandler } from "../background/messageHandler.js";
import { registerSkipStats } from "../background/skipStats.js";
import { resetStats } from "../shared/settingsStore.js";
import { MSG_RESET_STATS } from "../shared/messaging.js";
import {
  STATS_KEY, STATS_GENERATION_KEY, STATS_PENDING_PREFIX, STATS_RECEIPT_PREFIX
} from "../shared/categories.js";

let fails = 0;
const ok = (pass, name) => {
  if (!pass) fails++;
  console.log(pass ? "[PASS]" : "[FAIL]", name);
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const options = { id: "test", origin: "chrome-extension://test" };
const isEvent = (key) => key.startsWith(STATS_PENDING_PREFIX);
const store = { skipStats: { count: 8, seconds: 100 }, channelWhitelist: ["@keep"] };
const pending = () => Object.keys(store).filter(isEvent);
const receipts = () => Object.keys(store).filter((key) => key.startsWith(STATS_RECEIPT_PREFIX));
let sessionState = {};
const session = {
  async get() { return { ...sessionState }; },
  async set(data) { Object.assign(sessionState, data); }
};
const totals = (count, seconds) => store.skipStats.count === count && store.skipStats.seconds === seconds;
const tabs = new Set();
const reads = [];
let listener, changed, scans = 0;
function publish(changes) {
  changed?.(structuredClone(changes));
  for (const fn of tabs) fn(structuredClone(changes), "local");
}
const local = {
  onChanged: { addListener(fn) { changed = fn; } },
  async getKeys() { scans++; return Object.keys(store); },
  async get(query) {
    const keys = query == null ? Object.keys(store) : [].concat(query);
    if (keys.includes(STATS_KEY)) reads.push(store.skipStats.count);
    return structuredClone(Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])));
  },
  async set(data) {
    const changes = {};
    for (const [k, value] of Object.entries(data)) {
      changes[k] = { oldValue: store[k], newValue: value };
      store[k] = structuredClone(value);
    }
    publish(changes);
  },
  async remove(keys) {
    const changes = {};
    for (const k of keys) {
      changes[k] = { oldValue: store[k] };
      delete store[k];
    }
    publish(changes);
  }
};
globalThis.chrome = {
  runtime: {
    id: "test",
    onMessage: { addListener(fn) { listener = fn; } },
    sendMessage: (msg) => new Promise((resolve) => {
      if (listener(msg, options, resolve) !== true) throw new Error("reply channel closed");
    })
  },
  storage: { local, session }
};
registerMessageHandler();
await registerSkipStats();

async function tab(crypto = globalThis.crypto) {
  const self = {};
  const runtime = { id: "test" };
  const storage = { local, onChanged: { addListener(fn) { tabs.add(fn); } } };
  for (const file of ["config", "settingsClient", "skipCounter"]) {
    const source = readFileSync(new URL("../content/" + file + ".js", import.meta.url), "utf8");
    new Function("self", "chrome", "crypto", source)(self, { runtime, storage }, crypto);
  }
  await self.__SBSKIP__.settings.whitelist();
  return { ...self.__SBSKIP__, runtime };
}
const a = await tab(), b = await tab();
ok(a.STORAGE.STATS_GENERATION_KEY === STATS_GENERATION_KEY &&
   a.STORAGE.STATS_PENDING_PREFIX === STATS_PENDING_PREFIX && a.STORAGE.STATS_RECEIPT_PREFIX === STATS_RECEIPT_PREFIX,
   "content and worker agree on the reset, receipt and pending keys");

const closing = await tab();
closing.recordSkip(3.125);
ok(pending().length === 1, "the skip is handed to local storage in the same turn");
closing.runtime.id = undefined;
await settle();
ok(totals(9, 103.125) && !pending().length, "closed tab's skip reaches existing 1.6 totals once");
ok(receipts().length === 1 && store[receipts()[0]] === true, "an unanswered write leaves only a boolean receipt");

// Independent snapshots catch overlapping reads of the same totals.
await resetStats();
ok(!receipts().length, "reset removes any orphaned receipt");
const beforeBurst = scans;
reads.length = 0;
for (let i = 0; i < 10; i++) {
  a.recordSkip(2);
  b.recordSkip(3);
}
ok(pending().length === 20, "concurrent tabs never overwrite each other's pending changes");
await settle();
ok(totals(20, 50) && !pending().length, "all twenty skips and their seconds are counted");
ok(reads.length === 20 && reads.every((count, i) => count === i), "each read follows the previous write");
ok(scans === beforeBurst, "normal updates only read the notified keys and the shared totals");

const undoA = a.recordSkip(5);
const undoB = b.recordSkip(7);
await Promise.all([undoA(), undoA()]);
await settle();
ok(totals(21, 57), "fast double Undo reverses only one skip");
await undoB();
await settle();
ok(totals(20, 50), "the other tab can independently undo its skip");

// Stall an aggregate write across a reset and exercise an old open notice.
const set = local.set;
let release;
local.set = async (data) => {
  if (data[STATS_KEY]) await new Promise((resolve) => { release = resolve; });
  await set(data);
};
const undoOld = a.recordSkip(60);
await settle();
local.set = set;
const resetting = resetStats();
await settle();
ok(totals(20, 50), "a reset cannot overtake the in-flight write");
release();
await resetting;
await settle();
ok(totals(0, 0), "the pre-reset skip does not reappear");
const undoNew = b.recordSkip(3);
await settle();
await undoOld();
await settle();
ok(totals(1, 3), "an earlier Undo cannot consume a post-reset skip in another tab");
await undoNew();
await settle();
ok(totals(0, 0), "the new skip still has a working Undo");

// A delayed read or a write still in transit must respect a reset.
const get = local.get;
local.get = async (keys) => {
  const snapshot = await get(keys);
  await new Promise((resolve) => { release = resolve; });
  return snapshot;
};
const loading = a.settings.whitelist();
await settle();
local.get = get;
await resetStats();
release();
await loading;
ok(a.settings.statsGeneration() === store[STATS_GENERATION_KEY], "a late whitelist read cannot roll back a reset");
local.set = async (data) => {
  if (Object.keys(data).some(isEvent)) await new Promise((resolve) => { release = resolve; });
  await set(data);
};
a.recordSkip(12);
local.set = set;
await resetStats();
release();
await settle();
ok(totals(0, 0) && !pending().length, "an old event delivered after reset is discarded");

// A busy tab can receive storage.onChanged after Reset has already succeeded.
const busy = await tab();
const tabListener = [...tabs].at(-1);
tabs.delete(tabListener);
await resetStats();
const lateNotice = busy.recordSkip(5);
await settle();
ok(totals(1, 5), "a new skip counts even before this tab sees the reset notification");
tabs.add(tabListener);
tabListener({ [STATS_GENERATION_KEY]: { newValue: store[STATS_GENERATION_KEY] } }, "local");
await lateNotice();
await settle();
ok(totals(0, 0), "the skip from the busy tab can still be undone");

// A queued recovery scans all pending keys. It can include a seek made
// after the reset was requested but before the reset reached the writer.
local.set = async (data) => {
  if (!data[STATS_KEY]) return set(data);
  local.set = set;
  await new Promise((resolve) => { release = resolve; });
  throw new Error("force a recovery scan before reset");
};
a.recordSkip(1);
await settle();
b.recordSkip(2);
const queuedReset = resetStats();
await settle();
const undoRecovered = a.recordSkip(12);
release();
await queuedReset;
await settle();
ok(totals(0, 0) && !pending().length, "reset includes all skips credited by the preceding recovery");
b.recordSkip(5);
await settle();
await undoRecovered();
await settle();
ok(totals(1, 5), "Undo of a recovered skip cannot debit a later skip after a queued reset");
await resetStats();

// The worker already counted the skip, but the original write promise is
// unresolved. Undo must leave the tab immediately, even if it then closes.
const fast = await tab();
local.set = async (data) => {
  local.set = set;
  // Hold back both forms of acknowledgement from the closing tab.
  const before = [...tabs];
  tabs.clear();
  const persisted = set(data);
  for (const fn of before) tabs.add(fn);
  await persisted;
  await new Promise((resolve) => { release = resolve; });
};
const fastUndo = fast.recordSkip(12);
await settle();
ok(totals(1, 12), "the worker received the skip before its delayed acknowledgement");
for (let i = 0; i < 80; i++) b.recordSkip(2);
await settle();
ok(totals(81, 172), "other tabs can keep writing while both confirmations are delayed");
const reversal = fastUndo();
fast.runtime.id = undefined;
release();
await reversal;
await settle();
ok(totals(80, 160) && !receipts().length, "closing after Undo survives 80 other skips with both signals delayed");
await resetStats();

// A successful write is still reversible after many skips in other tabs.
const longUndo = a.recordSkip(10);
await settle();
for (let i = 0; i < 80; i++) b.recordSkip(1);
await settle();
ok(totals(81, 90) && !receipts().length, "acknowledged writes leave no receipt history");
await longUndo();
await settle();
ok(totals(80, 80), "an acknowledged skip remains reversible after its receipt is removed");
await resetStats();

// Chrome can dispatch onChanged before resolving the sender's set promise.
local.set = async (data) => {
  local.set = set;
  await set(data);
  await new Promise((resolve) => { release = resolve; });
};
const notifiedUndo = a.recordSkip(12);
await settle();
for (let i = 0; i < 80; i++) b.recordSkip(2);
await settle();
ok(receipts().length === 1, "only the outstanding write needs a receipt");
await notifiedUndo();
release();
await settle();
ok(totals(80, 160), "a delayed write reply cannot lose Undo after 80 skips in the other tab");
await resetStats();

const c = await tab();
const undoFraction = c.recordSkip(0.1);
const undoLarger = b.recordSkip(0.2);
await settle();
ok(totals(2, 0.1 + 0.2), "new and existing tabs share the persisted reset boundary");
await undoFraction();
await undoLarger();
await settle();
ok(totals(0, 0), "the final Undo leaves no fractional or negative seconds");

a.recordSkip(7);
await settle();
local.set = async () => { throw new Error("quota"); };
const failed = b.recordSkip(20);
let refused = false;
try { await resetStats(); } catch { refused = true; }
ok(refused && totals(1, 7), "a failed reset rejects and leaves totals intact");
local.set = set;
await failed();
await settle();
ok(totals(1, 7), "a failed record cannot be subtracted");
local.set = async () => {
  local.set = set;
  throw new Error("quota");
};
const immediateUndo = b.recordSkip(20);
await immediateUndo();
await settle();
ok(totals(1, 7) && !pending().length, "Undo before a failed write's reply cannot consume another skip");

// The worker can see both keys on disk before the original notification.
const handleChanges = changed;
changed = null;
const outOfOrder = a.recordSkip(5);
await outOfOrder();
changed = handleChanges;
const [originalKey, undoKey] = pending().sort();
changed({ [undoKey]: { newValue: store[undoKey] } });
await settle();
changed({ [originalKey]: { newValue: { seconds: 5 } } });
await settle();
ok(totals(1, 7) && !pending().length, "an Undo notification can arrive first without losing either event");

await local.set({
  [STATS_RECEIPT_PREFIX + STATS_PENDING_PREFIX + "bad"]: { corrupt: true },
  [STATS_PENDING_PREFIX + "bad_undo"]: { seconds: -8, generation: store[STATS_GENERATION_KEY], unconfirmed: true }
});
await settle();
ok(totals(1, 7) && !receipts().length, "an invalid receipt cannot authorize a subtraction");
await local.set({ [STATS_PENDING_PREFIX + "bad"]: { seconds: -8, generation: store[STATS_GENERATION_KEY] } });
await settle();
ok(totals(1, 7) && !pending().length, "a malformed reversal cannot consume a skip");
const unavailable = await tab({ randomUUID() { throw new Error("unavailable"); } });
let safe = true;
try { await unavailable.recordSkip(5)(); } catch { safe = false; }
ok(safe && totals(1, 7), "an unavailable key generator cannot interrupt playback or Undo");
let response;
listener({ type: MSG_RESET_STATS }, { id: "test", origin: "https://www.youtube.com" }, (reply) => { response = reply; });
await settle();
ok(response?.ok === false && totals(1, 7), "content cannot reset statistics");
for (const seconds of [0, -5, Infinity, NaN, "60", null]) a.recordSkip(seconds);
await settle();
ok(totals(1, 7) && !pending().length, "invalid durations cannot create credits or debits");

// Interrupt the worker on either side of the combined totals + null write.
local.set = async (data) => {
  if (data[STATS_KEY]) throw new Error("interrupted before commit");
  await set(data);
};
a.recordSkip(2);
await settle();
ok(totals(1, 7) && pending().length === 1, "uncommitted change remains recoverable");
local.set = set;
const remove = local.remove;
local.remove = async () => { throw new Error("interrupted after commit"); };
const cold = await import("../background/skipStats.js?cold");
await cold.registerSkipStats();
ok(totals(2, 9) && pending().length === 1 && store[pending()[0]] === null,
   "a cold worker commits the recovered skip and retires it before cleanup");
local.remove = remove;
delete local.getKeys;
changed = null;
const undoCold = a.recordSkip(4);
await undoCold();
local.get = async (keys) => {
  const result = await get(keys);
  return keys == null ? Object.fromEntries(Object.entries(result).reverse()) : result;
};
const restart = await import("../background/skipStats.js?restart");
await restart.registerSkipStats();
ok(totals(2, 9) && !pending().length && store.channelWhitelist[0] === "@keep",
   "restart without getKeys handles reversed storage order, retires nulls and preserves other records");

// A worker restart preserves receipts held for an open tab. A new browser
// session only needs receipts accompanying work that has yet to be processed.
local.get = get;
local.set = async (data) => {
  local.set = set;
  await set(data);
  await new Promise((resolve) => { release = resolve; });
};
const undoAcrossWake = a.recordSkip(3);
await settle();
const wake = await import("../background/skipStats.js?wake");
await wake.registerSkipStats();
ok(totals(3, 12) && receipts().length === 1, "worker suspension alone cannot invalidate a live tab's early Undo");
await undoAcrossWake();
release();
await settle();
ok(totals(2, 9) && !receipts().length, "Undo consumes the receipt after a worker restart");

const lostTab = await tab();
lostTab.recordSkip(8);
lostTab.runtime.id = undefined;
await settle();
const orphan = receipts()[0];
changed = null;
const queuedUndo = b.recordSkip(2);
await queuedUndo();
ok(totals(3, 17) && receipts().length === 2, "one orphan and one pending reversal survive a browser shutdown");
sessionState = {};
const nextSession = await import("../background/skipStats.js?nextSession");
await nextSession.registerSkipStats();
ok(totals(3, 17) && !(orphan in store) && !pending().length && !receipts().length,
   "a fresh browser cleans abandoned receipts and verifies a pending pair exactly once");

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
