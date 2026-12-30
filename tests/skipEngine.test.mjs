// Headless: content/skipEngine.js drives a real timeupdate through the skip path
// and pins the seams the view tests can't reach: that the engine forwards the
// skipped segment's LENGTH (and category) to skipNotice.show, records that length,
// and honors the showSkipNotice gate. Loads the REAL segmentFilter so the active
// set is computed for real, not stubbed. ASCII-only. Run: node tests/skipEngine.test.mjs
import { readFileSync } from "node:fs";

let fails = 0;
const ok = (c, msg) => { if (!c) { console.log("[FAIL]", msg); fails++; } else console.log("[PASS]", msg); };

function makeVideo() {
  const listeners = new Set();
  return {
    currentTime: 0,
    duration: 100,
    isConnected: true,
    addEventListener(type, fn) { if (type === "timeupdate") listeners.add(fn); },
    removeEventListener(type, fn) { if (type === "timeupdate") listeners.delete(fn); },
    fire() { for (const fn of listeners) fn({ target: this }); },
    get listenerCount() { return listeners.size; }
  };
}

// Build an engine harness with spy collaborators and a fake <video>.
function makeEngine({ showSkipNotice = true } = {}) {
  const self = { __SBSKIP__: {} };
  const NS = self.__SBSKIP__;
  NS.log = () => {};
  // Real active-set filter (not a stub), so the engine's own computeActive runs.
  new Function("self", readFileSync(new URL("../content/segmentFilter.js", import.meta.url), "utf8"))(self);
  NS.settings = { get: () => ({ enabled: true, categories: { sponsor: true }, minSegmentLength: 0, showSkipNotice }) };

  const recorded = [];
  const unrecorded = [];
  NS.recordSkip = (seconds) => {
    recorded.push(seconds);
    return () => unrecorded.push(seconds);
  };

  let shown = null;
  let showCalls = 0;
  NS.skipNotice = { show: (opts) => { showCalls++; shown = opts; }, clear: () => {} };

  const doc = {
    queries: 0,
    ad: null,
    querySelector() { this.queries++; return this.ad; }
  };

  new Function("self", "document", readFileSync(new URL("../content/skipEngine.js", import.meta.url), "utf8"))(self, doc);

  const video = makeVideo();
  return { NS, video, doc, fire: () => video.fire(), get shown() { return shown; },
    get showCalls() { return showCalls; }, recorded, unrecorded };
}

// A 64-second sponsor segment (10..74): the engine must forward length 64.
const raw = [{ start: 10, end: 74, category: "sponsor" }];

// 1. length + category forwarded to the notice, and the length recorded
{
  const eng = makeEngine();
  eng.NS.skipEngine.apply(eng.video, raw, { whitelisted: false });
  eng.video.currentTime = 20; // inside the segment
  eng.fire();
  ok(eng.video.currentTime === 74, "engine seeks to the segment end");
  ok(eng.shown && eng.shown.category === "sponsor", "notice receives the category");
  ok(eng.shown && eng.shown.length === 64, "notice receives the segment length (end - start)");
  ok(eng.recorded.length === 1 && eng.recorded[0] === 64, "the skipped length is recorded once");
  ok(typeof eng.shown.onUndo === "function", "notice receives an onUndo callback");
}

// 2. onUndo reverses the stat by the same length and seeks back to the segment start
{
  const eng = makeEngine();
  eng.NS.skipEngine.apply(eng.video, raw, { whitelisted: false });
  eng.video.currentTime = 20;
  eng.fire();
  eng.shown.onUndo();
  ok(eng.video.currentTime === 10, "onUndo seeks back to the segment start");
  ok(eng.unrecorded.length === 1 && eng.unrecorded[0] === 64, "onUndo reverses the same length");
}

// 3. showSkipNotice OFF: still skips + records, but shows no notice
{
  const eng = makeEngine({ showSkipNotice: false });
  eng.NS.skipEngine.apply(eng.video, raw, { whitelisted: false });
  eng.video.currentTime = 20;
  eng.fire();
  ok(eng.video.currentTime === 74, "notice off: still skips");
  ok(eng.recorded.length === 1 && eng.recorded[0] === 64, "notice off: still records the length");
  ok(eng.showCalls === 0, "notice off: no notice shown");
}

// 4. A previous player must never act on the next video's segments or cooldown.
{
  const { NS, video: old, recorded } = makeEngine();
  const player = makeVideo();
  NS.skipEngine.apply(old, []);
  NS.skipEngine.clear();
  ok(old.listenerCount === 0, "clear detaches the old listener");
  NS.skipEngine.apply(player, raw);
  NS.skipEngine.apply(player, raw);
  ok(player.listenerCount === 1, "same player has a single timeupdate listener");
  old.currentTime = player.currentTime = 20;
  old.fire();
  ok(old.currentTime === 20 && !recorded.length, "stale player cannot skip or record");
  player.fire();
  ok(player.currentTime === 74 && recorded.length === 1, "current player still skips");
  NS.skipEngine.apply(old, []);
  ok(player.listenerCount === 0, "replacement detaches the previous player without clear");
  NS.skipEngine.apply(null, raw);
  ok(old.listenerCount === 0, "missing player leaves no listener");
}

// 5. Defer the full-page ad check until the seek would actually happen.
{
  const { NS, video, fire, doc, recorded } = makeEngine();
  NS.skipEngine.apply(video, []);
  for (let i = 0; i < 1000; i++) fire();
  ok(doc.queries === 0, "1000 empty timeupdates perform zero DOM queries");
  NS.skipEngine.apply(video, raw);
  for (let i = 0; i < 1000; i++) fire();
  ok(doc.queries === 0, "1000 timeupdates outside a segment perform zero DOM queries");
  video.currentTime = 20;
  video.isConnected = false;
  fire();
  ok(!recorded.length && video.currentTime === 20, "detached player does not seek");
  video.isConnected = true;
  doc.ad = {};
  fire();
  ok(!recorded.length && video.currentTime === 20, "ad blocks seek without consuming the segment");
  doc.ad = null;
  fire();
  ok(video.currentTime === 74 && recorded.length === 1, "content resumes after the ad");
  video.currentTime = 20;
  const before = doc.queries;
  fire();
  ok(doc.queries === before && video.currentTime === 20, "scrubbed-back segment skips the DOM check");
}

// 6. An Undo survives same-video updates. Navigation resets it even on a reused player.
{
  const eng = makeEngine();
  const { NS, video, fire, unrecorded, recorded } = eng;
  NS.skipEngine.apply(video, raw);
  video.currentTime = 20;
  fire();
  const undo = eng.shown.onUndo;
  undo();
  NS.skipEngine.reapply();
  fire();
  ok(video.currentTime === 10 && recorded.length === 1, "settings do not cancel Undo");
  NS.skipEngine.apply(video, raw.map((s) => ({ ...s })));
  fire();
  ok(video.currentTime === 10 && recorded.length === 1, "same-video refresh preserves Undo");
  NS.skipEngine.clear();
  NS.skipEngine.apply(video, raw);
  video.currentTime = 20;
  undo();
  ok(video.currentTime === 20 && unrecorded.length === 1, "old Undo cannot affect a reused player");
  fire();
  ok(video.currentTime === 74 && recorded.length === 2, "navigation resets cooldown even for identical times");
}

// 7. An Undo cannot seek into an ad or a player that is no longer active.
{
  const eng = makeEngine();
  const { NS, video, fire, doc, unrecorded } = eng;
  NS.skipEngine.apply(video, raw);
  video.currentTime = 20;
  fire();
  doc.ad = {};
  eng.shown.onUndo();
  ok(video.currentTime === 74 && !unrecorded.length, "Undo ignores an ad");
  doc.ad = null;
  NS.skipEngine.apply(makeVideo(), raw);
  eng.shown.onUndo();
  ok(video.currentTime === 74 && !unrecorded.length, "Undo ignores a replaced player");
}

// 8. A single timeupdate never seeks backwards through overlapping or end segments.
{
  const { NS, video, fire, recorded } = makeEngine();
  NS.skipEngine.apply(video, [...raw, { start: 15, end: 30, category: "sponsor" },
    { start: 73, end: 100, category: "sponsor" }]);
  video.currentTime = 20;
  fire();
  ok(video.currentTime === 74 && recorded.length === 1, "only one seek per timeupdate");
  fire();
  ok(video.currentTime === 99.95 && recorded.length === 2, "end sponsor leaves room for natural end");
}

// 9. Undo lets the whole segment play. SponsorBlock often lists the same span
// under two categories, or a shorter segment inside a longer one. The skip jumped
// over those as well, so none of them may cut the replay short.
{
  const eng = makeEngine();
  const { NS, video, fire, recorded, unrecorded } = eng;
  NS.skipEngine.apply(video, [...raw, { start: 10.2, end: 74.1, category: "sponsor" },
    { start: 30, end: 40, category: "sponsor" }, { start: 73, end: 90, category: "sponsor" }]);
  video.currentTime = 10;
  fire();
  ok(video.currentTime === 74, "outer segment is skipped");
  eng.shown.onUndo();
  for (const t of [10.3, 30, 39, 72]) {
    video.currentTime = t;
    fire();
    ok(video.currentTime === t, "undone segment keeps playing at " + t);
  }
  ok(recorded.length === 1 && unrecorded.length === 1, "replay records no further skips");
  video.currentTime = 73;
  fire();
  ok(video.currentTime === 90, "a segment that runs past the undone one is still skipped");
  // An earlier segment that only touches the undone one was not part of this skip.
  NS.skipEngine.clear();
  NS.skipEngine.apply(video, [{ start: 0, end: 10.1, category: "sponsor" }, ...raw]);
  video.currentTime = 11;
  fire();
  eng.shown.onUndo();
  video.currentTime = 5;
  fire();
  ok(video.currentTime === 10.1, "an earlier overlapping segment is still skipped");
}

// 10. Seeking back into a skipped segment lets it play (case 5) even when the
// same span is listed under two categories or a shorter segment lies inside it.
{
  const { NS, video, fire, recorded } = makeEngine();
  NS.skipEngine.apply(video, [...raw, { start: 10, end: 73, category: "sponsor" },
    { start: 30, end: 40, category: "sponsor" }, { start: 73.5, end: 90, category: "sponsor" }]);
  video.currentTime = 10;
  fire();
  ok(video.currentTime === 74, "outer segment is skipped once");
  for (const t of [20, 30, 39, 72]) {
    video.currentTime = t;
    fire();
    ok(video.currentTime === t, "scrubbed-back segment keeps playing at " + t);
  }
  ok(recorded.length === 1, "replaying the segment records no further skips");
  video.currentTime = 74;
  fire();
  ok(video.currentTime === 90, "a segment that runs past the skipped one is still skipped");
}

// 11. Segments that start together are one skip, whichever is listed first.
// Real layout (ytYGLzEkdsA): interaction 0-22.87, then sponsor 0-23.566.
// Expected by hand: the viewer misses 23.566 s once, so the statistics gain one
// skip of 23.566 s, and Undo takes all of it back.
for (const layout of [[[0, 22.87], [0, 23.566]], [[0, 23.566], [0, 22.87]], [[0, 22.87], [0.1, 23.566]]]) {
  const eng = makeEngine();
  const { NS, video, fire, recorded, unrecorded } = eng;
  const end = 23.566;
  const start = layout.find((pair) => pair[1] === end)[0];
  const name = JSON.stringify(layout);
  NS.skipEngine.apply(video, layout.map(([from, to]) => ({ start: from, end: to, category: "sponsor" })));
  fire();
  fire();
  ok(video.currentTime === end && eng.showCalls === 1, "one seek and one notice for " + name);
  ok(recorded.length === 1 && recorded[0] === end - start, "one skip is counted for " + name);
  eng.shown.onUndo();
  for (const t of [video.currentTime, 0.3, 12, 22.9]) {
    video.currentTime = t;
    fire();
    ok(video.currentTime === t, "undone span plays at " + t + " for " + name);
  }
  ok(recorded.length === unrecorded.length, "Undo leaves nothing counted for " + name);
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
