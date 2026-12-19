// Headless: URL building (encoded params, 4-char prefix) + multi-video filter
// + empty/error normalization. Uses a mock fetch; real crypto.subtle for hash.
// Run: node tests/api.test.mjs
import { fetchSegments } from "../background/sponsorBlockApi.js";
import { API_TIMEOUT_MS } from "../background/constants.js";

let fails = 0;
const ok = (c, msg) => { if (!c) { console.log("[FAIL]", msg); fails++; } else console.log("[PASS]", msg); };

function mockFetch(status, body) {
  const fn = async (url) => { fn.lastUrl = url; return { status, ok: status >= 200 && status < 300, json: async () => body }; };
  return fn;
}

// --- found (multi-video array; must pick our videoID + sort by start) ---
const body = [
  { videoID: "OTHERvideo1", segments: [{ segment: [1, 2], UUID: "x", category: "sponsor" }] },
  { videoID: "5GKIUKsrnKo", segments: [
    { segment: [145.15292, 150], UUID: "b", category: "selfpromo" },
    { segment: [80.93964, 145.15292], UUID: "a", category: "sponsor" }
  ] }
];
const f = mockFetch(200, body);
const r = await fetchSegments("5GKIUKsrnKo", f);
ok(r.status === "found", "status found");
ok(r.segments.length === 2, "two segments returned");
ok(r.segments[0].start === 80.93964, "segments sorted by start");
ok(r.segments[0].category === "sponsor" && r.segments[0].end === 145.15292, "minimal shape preserved");
ok(f.lastUrl.includes("/5f6b?"), "url uses 4-char hash prefix");
ok(f.lastUrl.includes("service=YouTube"), "service=YouTube present");
ok(f.lastUrl.includes("actionType=skip"), "actionType=skip present");
ok(/categories=%5B%22sponsor%22/.test(f.lastUrl), "categories JSON-array is URL-encoded");
// Decode the categories param (order-agnostic) to prove hook is actually requested from the API.
const decodedCats = JSON.parse(new URL(f.lastUrl).searchParams.get("categories"));
ok(Array.isArray(decodedCats) && decodedCats.includes("hook"), "categories query includes hook");
ok(decodedCats[0] === "sponsor", "categories query still starts with sponsor");

// --- 404 -> empty ---
const r404 = await fetchSegments("5GKIUKsrnKo", mockFetch(404, null));
ok(r404.status === "empty" && r404.segments.length === 0, "404 normalizes to empty");

// --- 200 but no matching videoID -> empty ---
const rno = await fetchSegments("5GKIUKsrnKo", mockFetch(200, [{ videoID: "ZZZ", segments: [{ segment: [1, 2], category: "sponsor" }] }]));
ok(rno.status === "empty", "prefix hit with no matching videoID -> empty");

// --- non-404 error -> throw (caller caches "error") ---
let threw = false;
try { await fetchSegments("5GKIUKsrnKo", mockFetch(500, null)); } catch (_e) { threw = true; }
ok(threw, "HTTP 500 throws");

// One bad row must neither poison valid rows nor become a seek target.
const rows = [
  null, {}, { segment: [0, 3] },
  { category: "sponsor", segment: ["0", 3] },
  { category: "sponsor", segment: [0, null] },
  { category: "sponsor", segment: [-1, 3] },
  { category: "sponsor", segment: [3, 3] },
  { category: "sponsor", segment: [4, 3] },
  { category: "sponsor", segment: [0, Infinity] },
  { category: "sponsor", segment: [0, 3, 4] },
  { category: "sponsor", actionType: "mute", segment: [0, 3] },
  { category: "other", segment: [0, 3] },
  { category: "hook", actionType: "skip", segment: [0, 3] }
];
let mixed;
try {
  mixed = await fetchSegments("5GKIUKsrnKo", mockFetch(200, [{ videoID: "5GKIUKsrnKo", segments: rows }]));
} catch { /* the assertion below reports a lost result */ }
ok(mixed?.status === "found" && mixed.segments.length === 1 && mixed.segments[0].category === "hook",
   "invalid rows are isolated, only a valid skip at zero survives");

for (const malformed of [
  {}, [null], [{ videoID: " " }], [{ videoID: "5GKIUKsrnKo", segments: null }],
  [{ videoID: "5GKIUKsrnKo", segments: [null] }],
  [{ videoID: "5GKIUKsrnKo", segments: [{ category: "sponsor", actionType: null, segment: [0, 3] }] }],
  [{ videoID: "5GKIUKsrnKo", segments: [{ category: "", segment: [0, 3] }] }],
  [{ videoID: "5GKIUKsrnKo", segments: [{ category: "sponsor", segment: [5, 0] }] }]
]) {
  let failed = false;
  try { await fetchSegments("5GKIUKsrnKo", mockFetch(200, malformed)); } catch { failed = true; }
  ok(failed, "malformed response is a retryable failure, not a negative cache hit");
}

for (const segments of [
  [], [{ category: "sponsor", actionType: "mute", segment: [1, 2] }],
  [{ category: "unknown", segment: [1, 2] }]
]) {
  const result = await fetchSegments("5GKIUKsrnKo", mockFetch(200, [{ videoID: "5GKIUKsrnKo", segments }]));
  ok(result.status === "empty", "no applicable skip rows is a legitimate empty result");
}

// Trigger the real abort callback during JSON consumption without waiting 8s.
{
  const { setTimeout, clearTimeout } = globalThis;
  let timer = null;
  let aborted = false;
  globalThis.setTimeout = (fn, delay) => (timer = { fn, delay });
  globalThis.clearTimeout = (id) => { if (id === timer) timer = null; };
  try {
    await fetchSegments("5GKIUKsrnKo", async (_url, { signal }) => ({
      status: 200, ok: true,
      async json() {
        ok(timer?.delay === API_TIMEOUT_MS, "request timeout remains armed while reading the body");
        timer?.fn();
        if (signal.aborted) throw new Error("body aborted");
        return [];
      }
    }));
  } catch (e) {
    aborted = e.message === "body aborted";
  } finally {
    globalThis.setTimeout = setTimeout;
    globalThis.clearTimeout = clearTimeout;
  }
  ok(aborted && !timer, "stalled body aborts and releases its timer");
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
