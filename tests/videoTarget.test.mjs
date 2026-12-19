// Headless: select the real player and dispose temporary wait observers.
// Run: node tests/videoTarget.test.mjs
import { readFileSync } from "node:fs";

let fails = 0;
const ok = (condition, name) => {
  if (!condition) fails++;
  console.log(condition ? "[PASS]" : "[FAIL]", name);
};
const self = { __SBSKIP__: {} };
const observers = new Set(), timers = new Set();
const main = {}, preview = {};
let player = null;
const document = {
  documentElement: {},
  getElementById(id) { return id === "movie_player" ? player : null; },
  querySelector(selector) { return selector === "video" ? preview : null; }
};
class Observer {
  constructor(callback) { this.notify = callback; }
  observe() { observers.add(this); }
  disconnect() { observers.delete(this); }
}
new Function("self", "document", "MutationObserver", "setTimeout", "clearTimeout",
  readFileSync(new URL("../content/videoTarget.js", import.meta.url), "utf8"))(
  self, document, Observer, (fn) => { timers.add(fn); return fn; }, (fn) => timers.delete(fn)
);
const target = self.__SBSKIP__.videoTarget;
const idle = () => !timers.size && !observers.size;
ok(!target.current(), "ordinary video preview is not a watch player");
const controller = new AbortController();
const pending = target.waitFor(15000, controller.signal);
ok(timers.size === 1 && observers.size === 1, "wait has one observer and one timeout");
controller.abort();
ok(await pending === null && idle(), "navigation cancels the previous wait immediately");
ok(await target.waitFor(15000, controller.signal) === null && idle(), "pre-cancelled wait allocates nothing");

const missing = target.waitFor();
for (const fn of timers) fn();
ok(await missing === null && idle(), "timeout disconnects the observer");

const arriving = target.waitFor();
player = { querySelector: (selector) => selector === "video.html5-main-video" ? main : preview };
document.querySelector = () => preview;
for (const observer of observers) observer.notify();
ok(await arriving === main && idle(), "watch player wins over an earlier preview with the same class");
ok(await target.waitFor() === main && idle(), "existing player needs no observer");
player.querySelector = () => null;
ok(target.current() === null, "an empty watch player cannot fall through to a preview");
player = null;
ok(target.current() === null, "standalone preview with a main-video class is ignored");
document.getElementById = (id) => id === "player" ? { querySelector: () => main } : null;
ok(target.current() === main, "watch container supports the alternate player layout");

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
