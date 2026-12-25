// Headless end-to-end: a popup refresh on a still-open video must change
// the actual skip decision. Run: node tests/playbackSync.test.mjs
import { readFileSync } from "node:fs";
import { cacheKey, wlKey, TTL_MS } from "../shared/videoCache.js";
import { registerMessageHandler } from "../background/messageHandler.js";
import { registerSkipStats } from "../background/skipStats.js";
import en from "../shared/messages/en.js";

let fails = 0;
const ok = (condition, name) => {
  if (!condition) fails++;
  console.log(condition ? "[PASS]" : "[FAIL]", name);
};
const id = "5GKIUKsrnKo";
const keys = cacheKey(id);
let now = Date.now();
Date.now = () => now;
const listeners = new Set();
const store = {};
const local = {
  onChanged: { addListener(fn) { listeners.add((changes, area) => { if (area === "local") fn(changes); }); } },
  async get(key) {
    const list = Array.isArray(key) ? key : [key];
    return structuredClone(Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])));
  },
  async getKeys() { return Object.keys(store); },
  async set(values) {
    const changed = {};
    for (const [k, v] of Object.entries(values)) {
      changed[k] = { oldValue: store[k], newValue: v };
      if (v === undefined) delete store[k];
      else store[k] = v;
    }
    for (const listener of listeners) listener(structuredClone(changed), "local");
  },
  async remove(keys) { await this.set(Object.fromEntries([].concat(keys).map((k) => [k, undefined]))); }
};
let handler, requests = 0, delivered;
globalThis.chrome = {
  runtime: {
    id: "test",
    onMessage: { addListener(fn) { handler = fn; } },
    sendMessage(msg, done) {
      requests++;
      handler(msg, {}, (response) => { done(response); delivered?.(); });
    }
  },
  tabs: { async query() { return [{ url: "https://www.youtube.com/watch?v=" + id }]; } },
  storage: {
    sync: { async get() { return {}; } }, local,
    onChanged: { addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); } }
  }
};
let fetches = 0;
globalThis.fetch = async () => {
  if (++fetches === 1) return { status: 404 };
  return { status: 200, ok: true, json: async () => [
    { videoID: id, segments: [{ category: "sponsor", segment: [10, 30] }] }
  ] };
};
registerMessageHandler();
await registerSkipStats();

// Only the visual surfaces are faked. The popup, storage events, worker,
// content orchestrator, filter and skip engine are the shipped modules.
const nodes = {};
function element() {
  return { style: {}, dataset: {}, classList: { toggle() {} }, append() {}, addEventListener() {} };
}
globalThis.document = {
  documentElement: {}, body: element(), querySelector: () => null, querySelectorAll: () => [],
  createElement: element, getElementById: (name) => nodes[name] ??= element()
};
const self = {};
const load = (file) => new Function("self", readFileSync(new URL("../content/" + file + ".js", import.meta.url), "utf8"))(self);
for (const script of ["config", "swClient", "settingsClient", "channel", "skipCounter", "segmentFilter", "skipEngine"]) load(script);
const ns = self.__SBSKIP__;
const player = Object.assign(new EventTarget(), { currentTime: 12, duration: 100, isConnected: true });
const play = (time) => { player.currentTime = time; player.dispatchEvent(new Event("timeupdate")); };
const settle = () => new Promise((resolve) => setImmediate(resolve));
let notice;
ns.log = () => {};
ns.skipNotice = { show(value) { notice = value; }, clear() {} };
ns.channel.current = () => "@owner";
ns.videoTarget = { current: () => player, waitFor: async () => player };
const draws = [];
ns.timelineMarkers = {
  clear() {}, reapply() {},
  render(video, segments, opts) { draws.push({ video, segments, ...opts }); }
};
let current = id, navigate;
const ready = new Promise((resolve) => {
  ns.navigation = { start(fn) { navigate = fn; resolve(); }, currentVideoId: () => current, isMediaPending: () => false };
});
load("content");
await ready;
await navigate(id);
play(12);
ok(player.currentTime === 12 && store[keys].status === "empty" && draws.length === 1,
   "no skip on an empty result, worker write does not double-render");

now += TTL_MS.empty + 1000;
const answer = new Promise((resolve) => { delivered = resolve; });
await import("../popup/popup.js");
await answer;
ok(nodes["video-status"].textContent === en.popup_status_will_skip + " 1", "popup finds a newly added segment");
play(12);
ok(player.currentTime === 30, "same watch page immediately skips the new segment");
await settle();
ok(store.skipStats.count === 1 && store.skipStats.seconds === 20, "worker counted the skip");
ok(draws.length === 2 && draws.at(-1).segments.length === 1, "matching marker appears once");
notice?.onUndo();
const found = store[keys];
const before = draws.length;
await local.set({ [keys]: { ...found, fetchedAt: ++now } });
play(12);
await settle();
ok(draws.length === before && player.currentTime === 12 && store.skipStats.count === 0 && store.skipStats.seconds === 0,
   "an identical refresh preserves Undo and avoids repaint");
await local.set({ channelWhitelist: ["@owner"] });
ok(store[wlKey(id)]?.whitelisted === true && draws.at(-1).whitelisted,
   "whitelist edit takes immediate effect for the player, markers and popup");
const next = { ...found, fetchedAt: ++now, segments: [{ start: 40, end: 70, category: "sponsor" }] };
await local.set({ [keys]: next });
play(45);
await settle();
ok(player.currentTime === 45 && store.skipStats.count === 0 && draws.at(-1).whitelisted, "cache updates honor the whitelist");
await local.remove("channelWhitelist");
ok(!draws.at(-1).whitelisted && store[wlKey(id)]?.whitelisted === false, "removing the whitelist restores skipping");
await local.set({ [cacheKey("other123456")]: found });
await local.set({ [keys]: { ...found, videoId: "other123456", fetchedAt: ++now } });
await local.set({ [keys]: { ...found, fetchedAt: now - TTL_MS.found - 1 } });
await local.set({ [keys]: { ...found, fetchedAt: ++now, segments: [null] } });
await local.remove(keys);
play(45);
await settle();
ok(player.currentTime === 70 && store.skipStats.count === 1 && store.skipStats.seconds === 30,
   "foreign, stale, malformed and pruned entries do not replace good data");
ok(requests === 2 && fetches === 2, "whitelist and cache events do not cause more lookups");
await local.set({ [keys]: { ...found, status: "empty", segments: [], fetchedAt: ++now } });
ok(!draws.at(-1).segments.length, "an authoritative empty result removes old segments");
current = null;
await navigate(null);
await local.set({ [keys]: { ...next, fetchedAt: ++now } });
play(45);
await settle();
ok(player.currentTime === 45 && store.skipStats.count === 1, "a late update cannot arm a departed video");

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
