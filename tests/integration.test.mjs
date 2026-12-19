// Headless integration: the service-worker round-trip a content script drives.
// message {GET_SEGMENTS, videoId} -> messageHandler -> segmentService -> cache/api.
// Mocks chrome.runtime + chrome.storage.local + fetch; real crypto.subtle.
// Run: node tests/integration.test.mjs
const store = {};
let listener = null;
let fetchCount = 0;

globalThis.chrome = {
  runtime: {
    onMessage: { addListener(fn) { listener = fn; } }
  },
  storage: {
    local: {
      async get(k) {
        if (k === null || k === undefined) return { ...store };
        if (Array.isArray(k)) { const o = {}; for (const key of k) if (key in store) o[key] = store[key]; return o; }
        return k in store ? { [k]: store[k] } : {};
      },
      async set(obj) { Object.assign(store, obj); },
      async remove(keys) { (Array.isArray(keys) ? keys : [keys]).forEach((x) => delete store[x]); }
    }
  }
};

const fixtureBody = [
  { videoID: "OTHERvideo1", segments: [{ segment: [1, 2], category: "sponsor" }] },
  { videoID: "5GKIUKsrnKo", segments: [{ segment: [80.93964, 145.15292], UUID: "a", category: "sponsor" }] }
];
globalThis.fetch = async (_url) => {
  fetchCount++;
  return { status: 200, ok: true, json: async () => fixtureBody };
};

const { registerMessageHandler } = await import("../background/messageHandler.js");
registerMessageHandler();

/** Simulate chrome.runtime.sendMessage against the registered listener. */
function sendMessage(msg) {
  return new Promise((resolve) => {
    listener(msg, {}, resolve); // handler calls resolve as sendResponse
  });
}

let fails = 0;
const ok = (c, msg) => { if (!c) { console.log("[FAIL]", msg); fails++; } else console.log("[PASS]", msg); };

const r1 = await sendMessage({ type: "GET_SEGMENTS", videoId: "5GKIUKsrnKo" });
ok(r1 && r1.ok && r1.status === "found", "round-trip returns found");
ok(r1.segments.length === 1 && r1.segments[0].category === "sponsor", "correct segment for our videoID");
ok(fetchCount === 1, "API fetched exactly once");

const r2 = await sendMessage({ type: "GET_SEGMENTS", videoId: "5GKIUKsrnKo" });
ok(r2.status === "found", "second call still found");
ok(fetchCount === 1, "second call served from cache (no refetch)");

const rb = await sendMessage({ type: "GET_SEGMENTS", videoId: "x" });
ok(rb && rb.ok === false && rb.error === "bad videoId", "bad videoId rejected synchronously");

const request = { type: "GET_SEGMENTS", videoId: "5GKIUKsrnKo" };
const key = "sbseg_" + request.videoId;
const local = chrome.storage.local;
const read = local.get, write = local.set;
let reads = 0;
const writes = [];
local.get = async (k) => {
  if (k === key) reads++;
  return read(k);
};
local.set = async (obj) => {
  writes.push(obj[key]?.status);
  return write(obj);
};

// Two tabs can observe different snapshots if they race the cache read.
// Coalesce the entire round-trip, including a warm hit.
delete store[key];
const burst = () => Promise.all(Array.from({ length: 50 }, () => sendMessage(request)));
const cold = await burst();
ok(cold.every((r) => r.ok && r.status === "found" && r.segments.length === 1),
   "50 cold callers all receive segments");
ok(reads === 1 && fetchCount === 2 && writes.length === 1,
   "50 cold callers share one storage read, one fetch and one write");
reads = 0;
const warm = await burst();
ok(warm.every((r) => r.ok && r.status === "found") && reads === 1 && fetchCount === 2,
   "50 warm callers share one new read and no fetch");

// Segments can still be used in the active tab when the local cache fails.
local.get = async () => { throw new Error("storage read failed"); };
const unreadable = await sendMessage(request);
ok(unreadable.ok && unreadable.status === "found" && fetchCount === 3,
   "an unreadable cache does not disable a network lookup");
local.get = read;
delete store[key];
writes.length = 0;
local.set = async (obj) => {
  writes.push(obj[key].status);
  throw new Error("storage full");
};
const full = await sendMessage(request);
ok(full.ok && full.status === "found" && full.segments.length === 1,
   "failed cache write preserves the API result");
ok(writes.join() === "found", "failed write never triggers a second write with error status");

const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("offline"); };
const offline = await sendMessage(request);
ok(offline.ok && offline.status === "error" && !offline.segments.length,
   "network failure remains retryable even if its cache write also fails");
local.set = write;

// Never overwrite data we could not read with an error from an offline API.
store[key] = { videoId: request.videoId, fetchedAt: Date.now(), status: "found", segments: r1.segments };
local.get = async () => { throw new Error("storage still unavailable"); };
const unavailable = await sendMessage(request);
ok(unavailable.status === "error" && store[key].status === "found",
   "a double outage preserves an unreadable but valid cache entry");
local.get = async () => {
  local.get = read;
  throw new Error("transient read failure");
};
const recovered = await sendMessage(request);
ok(recovered.status === "found" && recovered.segments.length === 1,
   "cache recovery during an offline lookup serves the valid entry");
ok((await sendMessage(request)).status === "found", "next caller still gets the original hit");
delete store[key];

// The backoff TTL starts when the failed request ends. A slow connection
// must not shorten it, and an expired error must allow the next request.
const now = Date.now;
let clock = now();
let attempts = 0;
Date.now = () => clock;
try {
  globalThis.fetch = async () => {
    attempts++;
    clock += 7000;
    throw new Error("slow failure");
  };
  const failed = await sendMessage(request);
  ok(failed.status === "error" && store[key]?.fetchedAt === clock, "failure timestamp is the completion time");
  clock += 29000;
  const backoff = await sendMessage(request);
  ok(backoff.status === "error" && attempts === 1, "full 30-second backoff is respected");
  clock += 1001;
  globalThis.fetch = realFetch;
  const retry = await sendMessage(request);
  ok(retry.ok && retry.status === "found" && store[key].status === "found",
     "in-flight request released and error refreshed after TTL");
} finally {
  globalThis.fetch = realFetch;
  Date.now = now;
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
