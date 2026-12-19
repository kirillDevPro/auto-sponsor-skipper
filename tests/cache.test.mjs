// Headless: cache TTL per status, stale miss, and oldest-first per-prefix prune
// (segment cache AND the sbwl_ whitelist-decision records). Mocks chrome.storage.local
// in memory, with getKeys() so the real (getKeys) prune path is exercised — one case
// deletes it to cover the get(null) fallback too. Run: node tests/cache.test.mjs
const store = {};
globalThis.chrome = {
  storage: {
    local: {
      async get(k) {
        if (k === null || k === undefined) return { ...store };
        if (Array.isArray(k)) { const o = {}; for (const key of k) if (key in store) o[key] = store[key]; return o; }
        return k in store ? { [k]: store[k] } : {};
      },
      async getKeys() { return Object.keys(store); },
      async set(obj) { Object.assign(store, obj); },
      async remove(keys) { (Array.isArray(keys) ? keys : [keys]).forEach((x) => delete store[x]); }
    }
  }
};

const { getCached, setCached } = await import("../background/cache.js");
const { CACHE_MAX_ENTRIES } = await import("../background/constants.js");
const { CACHE_PREFIX, WL_PREFIX } = await import("../shared/videoCache.js");
const local = chrome.storage.local;
const { get, getKeys, remove } = local;

let fails = 0;
const ok = (c, msg) => { if (!c) { console.log("[FAIL]", msg); fails++; } else console.log("[PASS]", msg); };
const T0 = 1_000_000_000_000;
const H = 3600 * 1000, D = 24 * H;

await setCached("vid1", "found", [{ start: 1, end: 2, category: "sponsor" }], T0);
ok((await getCached("vid1", T0 + 1000))?.status === "found", "found: fresh hit");
ok((await getCached("vid1", T0 + 8 * D)) === null, "found: expires after 7d");

await setCached("vid2", "empty", [], T0);
ok((await getCached("vid2", T0 + 60 * 1000))?.status === "empty", "empty: fresh within 90s");
ok((await getCached("vid2", T0 + 120 * 1000)) === null, "empty: expires after 90s");

await setCached("vid3", "error", [], T0);
ok((await getCached("vid3", T0 + 20 * 1000))?.status === "error", "error: fresh within 30s");
ok((await getCached("vid3", T0 + 45 * 1000)) === null, "error: expires after 30s");

ok((await getCached("missing", T0)) === null, "missing key -> null");

// Older versions may have stored malformed API data. Never replay it.
const good = { videoId: "valid", status: "found", fetchedAt: T0,
  segments: [{ start: 0, end: 9, category: "sponsor" }] };
for (const [why, patch] of [
  ["wrong video", { videoId: "different" }],
  ["clock in the future", { fetchedAt: T0 + 1 }],
  ["non-numeric date", { fetchedAt: String(T0) }],
  ["unknown status", { status: "other" }],
  ["empty with segments", { status: "empty" }],
  ["error with segments", { status: "error" }],
  ["bad collection", { segments: {} }],
  ["missing row", { segments: [null] }],
  ["bad timestamp", { segments: [{ start: "0", end: 9, category: "sponsor" }] }],
  ["unknown category", { segments: [{ start: 0, end: 9, category: "unknown" }] }]
]) {
  store[CACHE_PREFIX + "valid"] = { ...good, ...patch };
  ok((await getCached("valid", T0)) === null, why + " -> cache miss");
}
store[CACHE_PREFIX + "valid"] = good;
ok((await getCached("valid", T0 + 7 * D))?.status === "found", "valid at exact TTL boundary");

// --- prune: seed over the cap in isolation, then one more write triggers prune ---
for (const k of Object.keys(store)) delete store[k];
for (let i = 0; i < CACHE_MAX_ENTRIES + 1; i++) {
  store[CACHE_PREFIX + "s" + i] = { videoId: "s" + i, fetchedAt: T0 + i, status: "found", segments: [] };
}
await setCached("newest", "found", [], T0 + 9_000_000); // -> over cap by 2, prune 2 oldest
const after = await chrome.storage.local.get(null);
const cnt = Object.keys(after).filter((k) => k.startsWith(CACHE_PREFIX)).length;
ok(cnt === CACHE_MAX_ENTRIES, "prune caps at CACHE_MAX_ENTRIES (" + cnt + ")");
ok(!(CACHE_PREFIX + "s0" in after), "oldest entry pruned");
ok(CACHE_PREFIX + "newest" in after, "newest entry kept");

// --- per-prefix prune: sbwl_ is capped independently of sbseg_, in REAL write order
// (content writes sbwl_; a later segment fetch's setCached runs the shared prune) ---
for (const k of Object.keys(store)) delete store[k];
// A few segment entries, well under cap, must be untouched by the sbwl_ prune.
store[CACHE_PREFIX + "keepA"] = { videoId: "keepA", fetchedAt: T0 + 5, status: "found", segments: [] };
store[CACHE_PREFIX + "keepB"] = { videoId: "keepB", fetchedAt: T0 + 6, status: "found", segments: [] };
// One malformed record with a MISSING fetchedAt (must sort as oldest) + a full cap of valid ones.
store[WL_PREFIX + "nofetch"] = { videoId: "nofetch", whitelisted: false };
for (let i = 0; i < CACHE_MAX_ENTRIES; i++) {
  store[WL_PREFIX + "w" + i] = { videoId: "w" + i, whitelisted: false, fetchedAt: T0 + 100 + i };
}
await setCached("trigger", "found", [], T0 + 9_000_000); // a segment write triggers the shared prune
const after2 = await chrome.storage.local.get(null);
const wlCount = Object.keys(after2).filter((k) => k.startsWith(WL_PREFIX)).length;
ok(wlCount === CACHE_MAX_ENTRIES, "sbwl_ capped at CACHE_MAX_ENTRIES (" + wlCount + ")");
ok(!(WL_PREFIX + "nofetch" in after2), "sbwl_ missing-fetchedAt record pruned first (treated as oldest)");
ok(WL_PREFIX + "w" + (CACHE_MAX_ENTRIES - 1) in after2, "sbwl_ newest record kept");
ok(CACHE_PREFIX + "keepA" in after2 && CACHE_PREFIX + "keepB" in after2, "sbseg_ under cap untouched by sbwl_ prune");

// --- fallback path: with no local.getKeys, prune still caps via get(null) ---
delete chrome.storage.local.getKeys;
for (const k of Object.keys(store)) delete store[k];
for (let i = 0; i < CACHE_MAX_ENTRIES + 2; i++) {
  store[CACHE_PREFIX + "f" + i] = { videoId: "f" + i, fetchedAt: T0 + i, status: "found", segments: [] };
}
const fallbackReads = [];
local.get = async (keys) => { fallbackReads.push(keys); return get(keys); };
await setCached("ftrigger", "found", [], T0 + 9_000_000);
local.get = get;
ok(fallbackReads.length === 2 && fallbackReads[0] === null && fallbackReads[1]?.length === 3,
   "fallback reuses the full snapshot and rechecks only the three excess keys");
const after3 = await chrome.storage.local.get(null);
const segCount3 = Object.keys(after3).filter((k) => k.startsWith(CACHE_PREFIX)).length;
ok(segCount3 === CACHE_MAX_ENTRIES, "fallback (no getKeys) path still caps sbseg_ (" + segCount3 + ")");
ok(!(CACHE_PREFIX + "f0" in after3), "fallback path prunes the oldest");

// --- a prune failure must NOT fail the segment write (best-effort maintenance) ---
for (const k of Object.keys(store)) delete store[k];
for (let i = 0; i < CACHE_MAX_ENTRIES + 1; i++) {
  store[CACHE_PREFIX + "p" + i] = { videoId: "p" + i, fetchedAt: T0 + i, status: "found", segments: [] };
}
const realRemove = chrome.storage.local.remove;
chrome.storage.local.remove = async () => { throw new Error("remove boom"); };
let setThrew = false;
let result = null;
try {
  result = await setCached("survivor", "found", [{ start: 1, end: 9, category: "sponsor" }], T0 + 9_000_000);
} catch { setThrew = true; }
chrome.storage.local.remove = realRemove;
ok(!setThrew, "setCached resolves even when pruning throws");
ok(result && result.status === "found", "setCached returns the written entry despite a prune failure");
ok(CACHE_PREFIX + "survivor" in store, "the segment write persisted despite the prune failure");

// A burst across distinct videos should need only one pass over the full cache.
for (const k of Object.keys(store)) delete store[k];
for (let i = 0; i < CACHE_MAX_ENTRIES; i++) {
  store[CACHE_PREFIX + "burst" + i] = { fetchedAt: T0 + i };
}
let keyReads = 0, removals = 0;
const valueReads = [];
local.getKeys = async () => { keyReads++; return getKeys(); };
local.get = async (keys) => { valueReads.push(keys.length); return get(keys); };
local.remove = async (keys) => { removals++; return remove(keys); };
await Promise.all(Array.from({ length: 15 }, (_, i) =>
  setCached("arrival" + i, "empty", [], T0 + 100000 + i)));
ok(keyReads === 1 && valueReads.join() === [CACHE_MAX_ENTRIES + 15, 15].join() && removals === 1,
   "15 simultaneous arrivals share one full read, 15-key check and removal");
ok(Object.keys(store).length === CACHE_MAX_ENTRIES &&
   !store[CACHE_PREFIX + "burst14"] && store[CACHE_PREFIX + "burst15"],
   "batched pruning removes only the 15 oldest entries");

// A write that completes after a snapshot was taken needs a follow-up pass.
let release;
let scanned;
const scanning = new Promise((resolve) => { scanned = resolve; });
let scans = 0;
local.getKeys = async () => {
  const keys = await getKeys();
  if (++scans === 1) {
    scanned();
    await new Promise((resolve) => { release = resolve; });
  }
  return keys;
};
const first = setCached("first", "empty", [], T0 + 200000);
await scanning;
const next = setCached("second", "empty", [], T0 + 200001);
await Promise.resolve();
release();
await Promise.all([first, next]);
ok(scans === 2 && Object.keys(store).length === CACHE_MAX_ENTRIES,
   "arrivals during a pass schedule a second snapshot and restore the cap");
ok(store[CACHE_PREFIX + "first"] && store[CACHE_PREFIX + "second"],
   "both late arrivals survive pruning");

// Both groups over cap, with an unrelated local key and a broken timestamp.
store.skipStats = { count: 13, seconds: 45 };
for (let i = 0; i < CACHE_MAX_ENTRIES; i++) {
  store[WL_PREFIX + "live" + i] = { fetchedAt: T0 + i };
}
store[WL_PREFIX + "invalid"] = { fetchedAt: "invalid" };
valueReads.length = removals = 0;
await setCached("last", "empty", [], T0 + 300000);
ok(valueReads.join() === [2 * (CACHE_MAX_ENTRIES + 1), 2].join() && removals === 1,
   "two over-cap groups share the full read, two-key check and removal");
ok(!store[WL_PREFIX + "invalid"] && store[WL_PREFIX + "live0"] &&
   !store[CACHE_PREFIX + "burst17"] && store[CACHE_PREFIX + "burst18"] &&
   store.skipStats.count === 13, "prefixes trim independently without touching other storage");

// An eviction candidate may be refreshed after the snapshot (e.g. another tab
// re-stamped a whitelist decision). Do not erase its replacement.
for (const prefix of [CACHE_PREFIX, WL_PREFIX]) {
  for (const k of Object.keys(store)) delete store[k];
  for (let i = 0; i < CACHE_MAX_ENTRIES + (prefix === WL_PREFIX ? 1 : 0); i++) {
    store[prefix + i] = { fetchedAt: T0 + i };
  }
  if (prefix === CACHE_PREFIX) delete local.getKeys;
  else local.getKeys = getKeys;
  let refreshed = false, overlapping;
  local.get = async (keys) => {
    const snapshot = await get(keys);
    if (!refreshed) {
      refreshed = true;
      if (prefix === CACHE_PREFIX) {
        overlapping = setCached("0", "empty", [], T0 + 500000);
      } else {
        await local.set({ [prefix + "0"]: { fetchedAt: T0 + 500000, whitelisted: true } });
      }
    }
    return snapshot;
  };
  await setCached("other", "empty", [], T0 + 400000);
  await overlapping;
  ok(store[prefix + "0"]?.fetchedAt === T0 + 500000 && !(prefix + "1" in store),
     prefix + " refreshed during pruning survives, next oldest removed");
}

// Each storage read produces a new object graph, including malformed values.
local.get = async (keys) => structuredClone(await get(keys));
store[WL_PREFIX + "broken"] = { fetchedAt: {} };
await setCached("triggerAgain", "empty", [], T0 + 600000);
ok(!(WL_PREFIX + "broken" in store) && store[WL_PREFIX + "2"],
   "cloned invalid timestamp cannot keep a broken record over the cap");

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
