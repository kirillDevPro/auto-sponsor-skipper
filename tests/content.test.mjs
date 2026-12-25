// Headless: content/content.js orchestrator — specifically that onVideo records the
// enforced whitelist decision into sbwl_<videoId> for the popup, with the fail-open
// equivalence (unreadable channel == not whitelisted) the skip path uses, and that a
// rejected storage write can't break the flow. Stubs every NS collaborator + a fake
// chrome.storage; loads the REAL config.js (NS.STORAGE/contextAlive) and content.js.
// ASCII-only. Run: node tests/content.test.mjs
import { readFileSync } from "node:fs";

let fails = 0;
const ok = (c, msg) => { if (!c) { console.log("[FAIL]", msg); fails++; } else console.log("[PASS]", msg); };
const tick = () => new Promise((r) => setTimeout(r, 0)); // let the load-time .then() run

// Build a content orchestrator with stubbed collaborators and a fake storage.
function makeContent({ channel = "UCabc", ownerVideo = null, whitelist = [], rejectSet = false, videoNull = false, seed = {} } = {}) {
  const store = { ...seed };
  const setCalls = [];
  const removeCalls = [];
  globalThis.chrome = {
    runtime: { id: "test" }, // NS.contextAlive() -> true
    storage: {
      local: {
        async set(obj) {
          setCalls.push(obj);
          if (rejectSet) return Promise.reject(new Error("quota"));
          Object.assign(store, obj);
        },
        async remove(key) {
          removeCalls.push(key);
          delete store[key];
        }
      }
    }
  };

  const self = { __SBSKIP__: {} };
  const NS = self.__SBSKIP__;
  // Real config for NS.STORAGE.WL_PREFIX + NS.contextAlive + NS.log.
  new Function("self", readFileSync(new URL("../content/config.js", import.meta.url), "utf8"))(self);
  NS.log = () => {};

  NS.getSegments = async () => ({ ok: true, status: "found", segments: [{ start: 1, end: 2, category: "sponsor" }] });
  let player = videoNull ? null : { isConnected: true };
  NS.videoTarget = { waitFor: async () => player, current: () => player };
  NS.settings = { load: async () => {}, whitelist: async () => whitelist, get: () => ({}) };
  // ownerVideo: the video the rendered owner link belongs to, null when the page does not say.
  NS.channel = {
    isWhitelisted: (list) => !!channel && list.includes(channel),
    current: () => channel || null,
    isPending: (id) => !channel || (!!ownerVideo && ownerVideo !== id)
  };
  NS.skipEngine = { apply() {}, clear() {}, reapply() {} };
  NS.timelineMarkers = { render() {}, clear() {}, reapply() {} };
  NS.skipNotice = { clear() {} };
  let onVideo = null, refresh = null;
  let current = null;
  NS.navigation = {
    start(cb, onRefresh) { onVideo = cb; refresh = onRefresh; },
    currentVideoId: () => current,
    isMediaPending: () => false
  };

  const timers = new Map();
  const schedule = (fn, delay) => { timers.set(fn, delay); return fn; };
  new Function("self", "setTimeout", "clearTimeout", readFileSync(new URL("../content/content.js", import.meta.url), "utf8"))(
    self, schedule, (fn) => timers.delete(fn)
  );
  return {
    NS, store, setCalls, removeCalls, timers,
    run: (id) => { current = id; return onVideo(id); },
    replace(video, keepOld = false) { if (player && !keepOld) player.isConnected = false; player = video; },
    setChannel(value, video = null) { channel = value; ownerVideo = video; },
    refresh: () => refresh?.(),
    ready: tick,
    setRejectSet: (v) => { rejectSet = v; } // toggle set-rejection between runs
  };
}

// 1. whitelisted channel -> record whitelisted:true
{
  const c = makeContent({ channel: "UCabc", whitelist: ["UCabc"] });
  await c.ready();
  await c.run("VIDEOaaaaaa");
  const rec = c.store["sbwl_VIDEOaaaaaa"];
  ok(rec && rec.videoId === "VIDEOaaaaaa" && rec.whitelisted === true && typeof rec.fetchedAt === "number",
     "records whitelisted:true for a whitelisted channel");
}

// 2. non-whitelisted channel -> record whitelisted:false
{
  const c = makeContent({ channel: "UCabc", whitelist: ["UCother"] });
  await c.ready();
  await c.run("VIDEObbbbbb");
  ok(c.store["sbwl_VIDEObbbbbb"].whitelisted === false, "records whitelisted:false for a non-whitelisted channel");
}

// 3. unreadable channel (null) -> fail-open equivalence once the bounded owner
// wait is over: recorded false, same as the skip path
{
  const c = makeContent({ channel: null, whitelist: ["UCabc"] });
  await c.ready();
  await c.run("VIDEOcccccc");
  ok(!c.store.sbwl_VIDEOcccccc && c.timers.size === 1 && [...c.timers.values()][0] === 250,
     "the owner wait rechecks every 250 ms");
  const realNow = Date.now;
  const fire = (offset) => {
    Date.now = () => realNow() + offset;
    try {
      for (const fn of [...c.timers.keys()]) { c.timers.delete(fn); fn(); }
    } finally { Date.now = realNow; }
  };
  fire(4800);
  ok(!c.store.sbwl_VIDEOcccccc && c.timers.size === 1, "the owner wait still holds before 5 s");
  fire(5200);
  ok(c.store.sbwl_VIDEOcccccc?.whitelisted === false && c.timers.size === 0,
     "unreadable channel records false after the 5 s wait (fail-open)");
}

// 4. a rejected storage write must not break onVideo (fire-and-forget with .catch)
{
  const c = makeContent({ channel: "UCabc", whitelist: [], rejectSet: true });
  await c.ready();
  let threw = false;
  try { await c.run("VIDEOdddddd"); } catch { threw = true; }
  await tick(); // allow the rejected promise's .catch to settle
  ok(!threw, "a rejected storage write does not throw out of onVideo");
  ok(c.setCalls.length === 1, "the stamp write was attempted once");
}

// 5. a real navigation invalidates a stale whitelist record from a prior visit
// (videoNull so nothing is re-stamped, making the removal observable)
{
  const c = makeContent({ channel: "UCabc", whitelist: ["UCabc"], videoNull: true,
    seed: { "sbwl_VIDEOeeeeee": { videoId: "VIDEOeeeeee", whitelisted: false, fetchedAt: 1 } } });
  await c.ready();
  await c.run("VIDEOeeeeee");
  ok(!("sbwl_VIDEOeeeeee" in c.store), "a real navigation clears the stale whitelist record (popup -> checking)");
}

// 6. no <video> bound -> the decision is NOT published (enforcement is inert; popup stays checking)
{
  const c = makeContent({ channel: "UCabc", whitelist: ["UCabc"], videoNull: true });
  await c.ready();
  await c.run("VIDEOffffff");
  ok(!("sbwl_VIDEOffffff" in c.store), "no video target -> no whitelist record stamped");
}

// 7. a failed re-stamp leaves NO stale record: the nav invalidate removed it first,
// so a rejected set can't leave the previous (now-wrong) decision authoritative
{
  const c = makeContent({ channel: "UCabc", whitelist: [], rejectSet: true,
    seed: { "sbwl_VIDEOgggggg": { videoId: "VIDEOgggggg", whitelisted: true, fetchedAt: 1 } } });
  await c.ready();
  await c.run("VIDEOgggggg");
  await tick();
  ok(!("sbwl_VIDEOgggggg" in c.store), "a failed re-stamp does not leave the stale decision behind");
}

// 8. same-video whitelist re-eval (videoId === lastVideoId, invalidation SKIPPED) with a rejected
// re-stamp still drops the record — the set-failure fallback, not the nav invalidate, protects here
{
  const c = makeContent({ channel: "UCabc", whitelist: ["UCabc"] });
  await c.ready();
  await c.run("VIDEOhhhhhh"); // real nav -> stamps whitelisted:true
  ok(c.store["sbwl_VIDEOhhhhhh"] && c.store["sbwl_VIDEOhhhhhh"].whitelisted === true, "initial same-video stamp present");
  c.setRejectSet(true);
  await c.run("VIDEOhhhhhh"); // same-video re-eval: clear block skipped; the re-stamp rejects
  await tick();
  ok(!("sbwl_VIDEOhhhhhh" in c.store), "a failed same-video re-stamp drops the record (popup -> checking)");
}

// 9. Slow retries are bounded, navigation-scoped and for transient errors only.
{
  const c = makeContent();
  await c.ready();
  const videoId = "VIDEOiiiiii";
  for (const error of ["bad videoId", "context invalidated"]) {
    c.NS.getSegments = async () => ({ ok: false, error });
    await c.run(videoId);
    ok(c.timers.size === 0, "no slow retry for " + error);
  }
  const calls = [];
  c.NS.getSegments = async (_id, options) => {
    calls.push(options);
    return { ok: true, status: "error", segments: [] };
  };
  await c.run(videoId);
  ok(c.timers.size === 1 && [...c.timers.values()][0] === 45000, "retry after API error TTL");
  const [retry] = c.timers.keys();
  await c.run(null);
  retry();
  await tick();
  ok(calls.length === 1 && !calls[0].isCurrent(), "leaving a video invalidates fast and slow retries");
}

// 10. The player can change while the network is pending and again after binding.
{
  const c = makeContent();
  await c.ready();
  const applied = [], rendered = [];
  c.NS.skipEngine.apply = (video) => applied.push(video);
  c.NS.timelineMarkers.render = (video) => rendered.push(video);
  let resolve, requests = 0;
  c.NS.getSegments = () => {
    requests++;
    return new Promise((done) => { resolve = done; });
  };
  const pending = c.run("VIDEOjjjjjj");
  const replacement = { isConnected: true };
  c.replace(replacement);
  resolve({ ok: true, status: "found", segments: [{ start: 5, end: 15, category: "sponsor" }] });
  await pending;
  ok(applied[0] === replacement && rendered[0] === replacement, "bind the player present after the response");
  c.refresh();
  ok(applied.length === 1 && c.setCalls.length === 1, "stable playback does not reapply or re-stamp");
  c.replace(null);
  c.refresh();
  ok(applied.at(-1) === null && !c.store.sbwl_VIDEOjjjjjj, "a missing player detaches and clears the decision");
  const later = { isConnected: true };
  c.replace(later);
  c.refresh();
  ok(applied.at(-1) === later && rendered.at(-1) === later && c.store.sbwl_VIDEOjjjjjj?.whitelisted === false,
     "late remount restores engine, markers and whitelist record");
  ok(requests === 1, "a remount reuses segments without another request");
  const third = { isConnected: true };
  c.replace(third, true);
  c.refresh();
  ok(applied.at(-1) === third && later.isConnected, "poll detects replacement even when old player stays connected");
}

// 11. An abandoned load must not apply or publish onto a different watch page.
{
  const c = makeContent();
  await c.ready();
  let resolve;
  const original = c.NS.getSegments;
  c.NS.getSegments = () => new Promise((done) => { resolve = done; });
  const pending = c.run("VIDEOkkkkkk");
  c.NS.getSegments = original;
  await c.run("VIDEOllllll");
  resolve({ ok: true, status: "empty", segments: [] });
  await pending;
  ok(!c.store.sbwl_VIDEOkkkkkk && c.store.sbwl_VIDEOllllll?.whitelisted === false,
     "older pending response cannot publish a decision after navigation");
}

// 12. Channel metadata can arrive after the player on the same watch URL.
{
  const c = makeContent({ channel: "@previous", whitelist: ["@new"] });
  await c.ready();
  await c.run("VIDEOmmmmmm");
  c.setChannel("@new");
  c.refresh();
  ok(c.store.sbwl_VIDEOmmmmmm?.whitelisted === true, "late channel metadata corrects the whitelist decision");
  c.refresh();
  ok(c.setCalls.length === 2, "unchanged channel metadata does not cause repeated writes");
  c.setChannel("@other");
  c.refresh();
  ok(c.store.sbwl_VIDEOmmmmmm?.whitelisted === false, "owner replacement also detected by safety poll");
}

// 13. A failed whitelist read cannot carry a previous allow decision to a remount.
{
  const c = makeContent();
  await c.ready();
  await c.run("VIDEOnnnnnn");
  const applied = [];
  c.NS.skipEngine.apply = (video) => applied.push(video);
  c.NS.settings.whitelist = async () => { throw new Error("storage unavailable"); };
  await c.NS.onWhitelistChanged();
  await tick();
  c.replace({ isConnected: true });
  c.refresh();
  ok(applied.includes(null) && !applied.at(-1) && !c.store.sbwl_VIDEOnnnnnn,
     "whitelist failure suspends enforcement through remount and clears the old stamp");
}

// 14. A new list and cache entry can land in either order during the request.
for (const cacheFirst of [true, false]) {
  const c = makeContent({ channel: "@fresh" });
  await c.ready();
  const draws = [];
  c.NS.timelineMarkers.render = (video, segments, opts) => draws.push({ video, segments, ...opts });
  let release;
  const id = "VIDEOoooooo";
  c.NS.getSegments = () => new Promise((resolve) => { release = resolve; });
  const pending = c.run(id);
  if (!cacheFirst) c.NS.onWhitelistChanged(["@fresh"]);
  const update = { videoId: id, status: "found", fetchedAt: Date.now(),
    segments: [{ start: 5, end: 15, category: "sponsor" }] };
  c.NS.onSegmentCacheChanged(update);
  if (cacheFirst) c.NS.onWhitelistChanged(["@fresh"]);
  release({ ok: true, status: "error", segments: [] });
  await pending;
  ok(draws.length === 1 && draws[0].segments[0]?.end === 15 && draws[0].whitelisted,
     "newer cache and whitelist updates beat both pending reads");
  ok(c.setCalls.length === 1, "overlapping updates publish once, cache first = " + cacheFirst);
  ok(c.timers.size === 0, "superseded failure does not schedule another request");
  c.NS.onSegmentCacheChanged({ ...update, status: "error", segments: [] });
  c.NS.onSegmentCacheChanged({ ...update, fetchedAt: Date.now() + 100000, segments: [], status: "empty" });
  ok(draws.length === 1, "errors and future timestamps cannot erase valid playback data");
}

// 15. A late write rejection must not delete a newer successful decision.
{
  const c = makeContent({ channel: "@owner" });
  await c.ready();
  const original = chrome.storage.local.set;
  let fail;
  chrome.storage.local.set = () => new Promise((_resolve, reject) => { fail = reject; });
  await c.run("VIDEOpppppp");
  chrome.storage.local.set = original;
  c.NS.onWhitelistChanged(["@owner"]);
  fail(new Error("delayed failure"));
  await tick();
  ok(c.store.sbwl_VIDEOpppppp?.whitelisted === true, "late failure does not erase the replacement decision");
  chrome.storage.local.set = () => { throw new Error("storage invalidated"); };
  c.NS.onWhitelistChanged([]);
  await tick();
  ok(!c.store.sbwl_VIDEOpppppp, "synchronous write failure also removes an obsolete decision");
}

// 16. A live whitelist failure holds playback until a valid decision is available.
{
  const c = makeContent();
  await c.ready();
  let bound = null;
  c.NS.skipEngine.apply = (video) => { bound = video; };
  c.NS.settings.whitelist = async () => { throw new Error("offline"); };
  await c.run("VIDEOqqqqqq");
  ok(!bound && !c.store.sbwl_VIDEOqqqqqq && c.timers.size === 1, "failed initial list read waits for recovery");
  c.NS.onWhitelistChanged([]);
  ok(!!bound && c.store.sbwl_VIDEOqqqqqq?.whitelisted === false, "list change restores playback immediately");
  ok(c.timers.size === 0, "list recovery cancels the outstanding retry");
}

// 17. Retry a failed stamp on the next edit, without repainting unchanged data.
{
  const c = makeContent({ channel: "@owner" });
  await c.ready();
  let draws = 0;
  c.NS.timelineMarkers.render = () => { draws++; };
  await c.run("VIDEOrrrrrr");
  c.setRejectSet(true);
  c.NS.onWhitelistChanged(["@owner"]);
  await tick();
  c.setRejectSet(false);
  c.NS.onWhitelistChanged(["@owner", "@another"]);
  ok(c.store.sbwl_VIDEOrrrrrr?.whitelisted && draws === 2, "an unchanged verdict recovers a missing stamp without redraw");
}

// 18. Two list failures have the same null value, but represent distinct events.
{
  const c = makeContent();
  await c.ready();
  c.NS.settings.whitelist = async () => { throw new Error("storage"); };
  await c.run("VIDEOssssss");
  let release;
  c.NS.settings.whitelist = () => new Promise((resolve) => { release = resolve; });
  const [retry] = c.timers.keys();
  retry();
  c.NS.onWhitelistChanged(null);
  release([]);
  await tick();
  ok(!c.store.sbwl_VIDEOssssss, "a newer invalid list supersedes a pending retry even if both are null");
}

// 19. A write for B must not mask a failed replacement of A's old decision.
{
  const c = makeContent({ channel: "@owner" });
  await c.ready();
  await c.run("VIDEOtttttt");
  const original = chrome.storage.local.set;
  let rejectA;
  chrome.storage.local.set = () => new Promise((_resolve, reject) => { rejectA = reject; });
  c.NS.onWhitelistChanged(["@owner"]);
  chrome.storage.local.set = original;
  await c.run("VIDEOuuuuuu");
  rejectA(new Error("delayed failure on A"));
  await tick();
  ok(!c.store.sbwl_VIDEOtttttt && !!c.store.sbwl_VIDEOuuuuuu, "a late failure invalidates only its own video's stamp");
}

// 20. An empty-to-empty refresh can also repair the popup after a storage outage.
{
  const c = makeContent({ rejectSet: true });
  await c.ready();
  let draws = 0;
  const videoId = "VIDEOvvvvvv";
  c.NS.timelineMarkers.render = () => { draws++; };
  c.NS.getSegments = async () => ({ ok: true, status: "empty", segments: [] });
  await c.run(videoId);
  await tick();
  c.setRejectSet(false);
  c.refresh();
  ok(c.setCalls.length === 1, "routine player polls never hammer failed storage");
  c.NS.onSegmentCacheChanged({ videoId, fetchedAt: Date.now(), status: "empty", segments: [] });
  ok(c.store.sbwl_VIDEOvvvvvv?.whitelisted === false && draws === 1,
     "same empty data recovers a failed publication without another render");
}

// 21. On a fresh page load the owner link renders after the player. A non-empty
// whitelist waits for it instead of skipping a whitelisted channel's opening segment.
{
  const c = makeContent({ channel: null, whitelist: ["@owner"] });
  await c.ready();
  const applied = [];
  c.NS.skipEngine.apply = (video, _segments, opts) => applied.push({ video, whitelisted: opts.whitelisted });
  await c.run("VIDEOwwwwwww");
  ok(!applied.some((a) => a.video && !a.whitelisted) && !c.store.sbwl_VIDEOwwwwwww,
     "an unread owner with a non-empty whitelist does not start skipping");
  c.setChannel("@owner");
  for (const fn of [...c.timers.keys()]) { c.timers.delete(fn); fn(); }
  ok(applied.at(-1)?.video && applied.at(-1).whitelisted === true && c.store.sbwl_VIDEOwwwwwww?.whitelisted === true,
     "the owner link arriving later binds the player as whitelisted");
}

// 22. Without a whitelist there is nothing to wait for.
{
  const c = makeContent({ channel: null, whitelist: [] });
  await c.ready();
  await c.run("VIDEOyyyyyyy");
  ok(c.store.sbwl_VIDEOyyyyyyy?.whitelisted === false && c.timers.size === 0,
     "an empty whitelist binds at once even before the owner link renders");
}

// 23. A bound player keeps its binding (and Undo) when the owner link briefly disappears.
{
  const c = makeContent({ channel: "@other", whitelist: ["@owner"] });
  await c.ready();
  const applied = [];
  c.NS.skipEngine.apply = (video) => applied.push(video);
  await c.run("VIDEOzzzzzzz");
  c.setChannel(null);
  c.refresh();
  ok(applied.length === 1 && applied[0] && c.timers.size === 0 && c.store.sbwl_VIDEOzzzzzzz?.whitelisted === false,
     "a transient owner loss after binding does not unbind the player");
}

// 24. Leaving the watch page cancels a pending owner recheck.
{
  const c = makeContent({ channel: null, whitelist: ["@owner"] });
  await c.ready();
  await c.run("VIDEOaaaaab1");
  ok(c.timers.size === 1, "owner wait pending");
  await c.run(null);
  ok(c.timers.size === 0, "navigation clears the owner recheck");
}

// 25. An in-page navigation keeps the previous video's owner link for about a second.
// It must not decide for the new video, whose opening segment would be skipped.
{
  const c = makeContent({ channel: "@previous", ownerVideo: "VIDEOaaaaab2", whitelist: ["@owner"] });
  await c.ready();
  const applied = [];
  c.NS.skipEngine.apply = (video, _segments, opts) => applied.push({ video, whitelisted: opts.whitelisted });
  await c.run("VIDEOaaaaab3");
  ok(!applied.some((a) => a.video) && !c.store.sbwl_VIDEOaaaaab3,
     "the previous video's owner does not start skipping on the new video");
  c.setChannel("@owner", "VIDEOaaaaab3");
  for (const fn of [...c.timers.keys()]) { c.timers.delete(fn); fn(); }
  ok(applied.at(-1)?.video && applied.at(-1).whitelisted === true && c.store.sbwl_VIDEOaaaaab3?.whitelisted === true,
     "the new video's owner binds the player as whitelisted");
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
