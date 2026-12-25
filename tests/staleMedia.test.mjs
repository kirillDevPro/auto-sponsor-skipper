// Headless: YouTube changes the watch URL before the player drops the previous
// video. The new video's segments must not act on the old playback. Runs the real
// navigation, content, filter and skip engine scripts. ASCII-only.
// Run: node tests/staleMedia.test.mjs
import { readFileSync } from "node:fs";

let fails = 0;
const ok = (c, msg) => { if (!c) fails++; console.log(c ? "[PASS]" : "[FAIL]", msg); };
const settle = () => new Promise((resolve) => setImmediate(resolve));
const script = (name) => readFileSync(new URL("../content/" + name + ".js", import.meta.url), "utf8");
const OLD = "VIDEOaaaaa1", NEW = "VIDEOaaaaa2";
const opening = [{ start: 0, end: 44, category: "sponsor" }];

/** Open OLD with a loaded player at 24 s, then return the controls of the page. */
async function open({ path = "/watch", loadedBeforeScript = false } = {}) {
  const page = { pathname: path, search: "?v=" + OLD };
  const listeners = {};
  const events = { addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); }, querySelector: () => null };
  const makePlayer = () => ({
    currentTime: 24, duration: 1000, isConnected: true, readyState: loadedBeforeScript ? 4 : 0, onTime: null,
    addEventListener(type, fn) { this.onTime = fn; },
    removeEventListener() { this.onTime = null; }
  });
  let player = makePlayer();
  const skipped = [];
  const timers = new Map();
  let poll, now = 1000;
  const NS = {
    log() {}, contextAlive: () => true, STORAGE: { WL_PREFIX: "sbwl_" }, DEFAULTS: { categories: { sponsor: true } },
    getSegments: async (id) => ({ ok: true, status: "found", segments: id === NEW ? opening : [] }),
    settings: { load: async () => {}, whitelist: async () => [], get: () => ({ enabled: true, categories: { sponsor: true } }) },
    channel: { isWhitelisted: () => false, isPending: () => false },
    videoTarget: { current: () => player, waitFor: async () => player },
    timelineMarkers: { render() {}, clear() {}, reapply() {} },
    skipNotice: { show() {}, clear() {} },
    recordSkip: (seconds) => { skipped.push(seconds); return () => {}; }
  };
  const chrome = { storage: { local: { set: async () => {}, remove: async () => {} } } };
  const run = (name) => new Function(
    "self", "location", "window", "document", "chrome", "setInterval", "setTimeout", "clearTimeout", "Date", script(name)
  )({ __SBSKIP__: NS }, page, events, events, chrome, (fn) => { poll = fn; },
    (fn, delay) => { timers.set(fn, delay); return fn; }, (fn) => timers.delete(fn), { now: () => now });
  for (const name of ["navigation", "segmentFilter", "skipEngine", "content"]) run(name);
  await settle();
  const metadata = (target) => { for (const fn of listeners.loadedmetadata) fn({ target }); };
  if (!loadedBeforeScript) { player.readyState = 4; metadata(player); }
  return {
    skipped, page, metadata,
    get player() { return player; },
    replacePlayer() { player = makePlayer(); },
    async poll() { poll(); await settle(); },
    play(time) { player.currentTime = time; player.onTime?.({ target: player }); },
    async load() { player.currentTime = 0; metadata(player); await settle(); },
    async wait(ms) { now += ms; for (const fn of [...timers.keys()]) { timers.delete(fn); fn(); } await settle(); }
  };
}

// 1. The 24 s position belongs to the old video, although the URL is already new.
// Skipping there would also use up the new video's segment for this navigation.
for (const loadedBeforeScript of [false, true]) {
  const c = await open({ loadedBeforeScript });
  c.page.search = "?v=" + NEW;
  await c.poll();
  c.play(24);
  ok(c.player.currentTime === 24 && !c.skipped.length, "the previous video is not skipped or counted");
  c.metadata({}); // a hover preview elsewhere on the page
  c.play(24.2);
  ok(c.player.currentTime === 24.2, "a preview's metadata does not end the wait");
  await c.load();
  c.play(0.1);
  ok(c.player.currentTime === 44 && c.skipped.length === 1, "the new video's opening segment is skipped once it loads");
}

// 2. The media can load before navigation is noticed. Nothing is left to wait for.
{
  const c = await open();
  c.page.search = "?v=" + NEW;
  await c.load();
  c.play(0.1);
  ok(c.player.currentTime === 44, "media loaded for the new URL skips at once");
}

// 3. The miniplayer loads videos outside /watch. Expanding it loads nothing.
{
  const c = await open({ path: "/" });
  c.page.pathname = "/watch";
  c.page.search = "?v=" + NEW;
  await c.poll();
  c.play(10);
  ok(c.player.currentTime === 44, "a video first loaded in the miniplayer skips at once");
}

// 4. A replacement player can load its media before it becomes the watch player.
{
  const c = await open();
  c.page.search = "?v=" + NEW;
  c.replacePlayer();
  await c.poll();
  c.play(0.1);
  ok(c.player.currentTime === 44, "a replaced player does not inherit the old wait");
}

// 5. A page that never reports new metadata must not lose skipping.
{
  const c = await open();
  c.page.search = "?v=" + NEW;
  await c.poll();
  await c.wait(4800);
  c.play(10);
  ok(c.player.currentTime === 10, "the wait holds before 5 s");
  await c.wait(400);
  c.play(10);
  ok(c.player.currentTime === 44, "the wait ends after 5 s");
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
