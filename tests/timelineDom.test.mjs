// Headless player lifecycle tests for marker geometry, observers and tooltips.
// Run: node tests/timelineDom.test.mjs
import { readFileSync } from "node:fs";

let fails = 0;
const ok = (condition, name) => {
  if (!condition) fails++;
  console.log(condition ? "[PASS]" : "[FAIL]", name);
};
const self = {};
const source = (name) => readFileSync(new URL("../content/" + name + ".js", import.meta.url), "utf8");
for (const name of ["config", "segmentFilter", "timelineGeometry"]) new Function("self", source(name))(self);
const ns = self.__SBSKIP__;
ns.settings = { get: () => ns.DEFAULTS };
ns.i18n = { catName: () => "Sponsor" };
const frames = new Map(), timers = new Map(), observers = new Set();
let sequence = 0;
const schedule = (map) => (fn) => { map.set(++sequence, fn); return sequence; };
function run(map) {
  const pending = [...map.values()];
  map.clear();
  for (const fn of pending) fn();
}
class Observer {
  targets = new Map();
  constructor(fn) { this.notify = fn; }
  observe(target, options) { observers.add(this); this.targets.set(target, options); }
  disconnect() { observers.delete(this); this.targets.clear(); }
}
function mutate(target = bar, attribute = null) {
  for (const observer of [...observers]) {
    const options = observer.targets.get(target);
    if (!options) continue;
    if (attribute ? options.attributeFilter?.includes(attribute) : options.childList) observer.notify();
  }
  run(timers);
}
class Element extends EventTarget {
  children = [];
  style = {};
  appendChild(el) {
    el.parentNode?.removeChild(el);
    this.children.push(el);
    el.parentNode = this;
  }
  removeChild(el) {
    this.children.splice(this.children.indexOf(el), 1);
    el.parentNode = null;
  }
  querySelector() { return null; }
  getAttribute() { return null; }
  contains(el) { return this.children.includes(el); }
  getBoundingClientRect() { return { left: 0, width: 100 }; }
  move(x) { this.dispatchEvent(Object.assign(new Event("mousemove"), { clientX: x })); }
  child(name) { return this.children.find((el) => el.className === name); }
}
const player = new Element(), video = new Element();
player.appendChild(video);
let bar = new Element();
player.appendChild(bar);
player.querySelector = (selector) => selector === ".ytp-progress-bar" ? bar : null;
const document = {
  createElement: () => new Element(),
  getElementById: (id) => id === "movie_player" ? player : null,
  querySelector: (selector) => selector === "#movie_player" ? player : player.querySelector(selector)
};
new Function("self", "document", "MutationObserver", "setTimeout", "clearTimeout",
  "requestAnimationFrame", "cancelAnimationFrame", source("timelineMarkers"))(
  self, document, Observer, schedule(timers), (id) => timers.delete(id),
  schedule(frames), (id) => frames.delete(id)
);
const layer = () => bar.child("sbskip-marker-layer");
const tip = () => bar.child("sbskip-tip");
const raw = [{ start: 10, end: 30, category: "sponsor" }];
video.duration = 100;
ns.timelineMarkers.render(video, raw);
ok(layer()?.children[0].style.left === "10%", "initial marker uses the available duration");
video.duration = 200;
video.dispatchEvent(new Event("durationchange"));
ok(layer()?.children[0].style.left === "5%" && layer().children[0].style.width === "10%",
   "marker follows a changed duration even when the first one was valid");
const stable = layer();
video.dispatchEvent(new Event("loadedmetadata"));
ok(stable === layer(), "unchanged metadata does not rebuild the overlay");
bar.move(7);
bar.move(12);
ok(frames.size === 1, "pointer updates share one animation frame");
bar.dispatchEvent(new Event("mouseleave"));
run(frames);
ok(tip()?.style.display === "none", "queued pointer movement cannot resurrect a tooltip after leave");
bar.move(10);
run(frames);
ok(tip()?.style.display === "block" && tip().textContent.includes("Sponsor"), "tooltip and geometry agree");
bar.getBoundingClientRect = () => ({ left: 200, width: 300 });
bar.move(218);
run(frames);
ok(tip()?.style.transform === "translateX(clamp(0px, 18px - 50%, 300px - 100%))",
   "tooltip uses the pointer relative to the resized bar and both edges of its own box");
delete bar.getBoundingClientRect;
const styles = readFileSync(new URL("../content/timeline.css", import.meta.url), "utf8");
const tipRule = styles.match(/\.sbskip-tip\s*\{([^}]+)\}/)?.[1] || "";
ok(/bottom:\s*calc\(100% \+ 4px\)/.test(tipRule) && /max-width:\s*100%/.test(tipRule) &&
   /box-sizing:\s*border-box/.test(tipRule) && /text-overflow:\s*ellipsis/.test(tipRule),
   "tooltip stays just above the bar and keeps long translations inside its width");
for (const child of [...bar.children]) bar.removeChild(child);
mutate();
ok(layer() && tip() && tip().style.display === "none", "same-bar rebuild restores both layer and hidden tooltip");
const retainedLayer = layer();
if (tip()) bar.removeChild(tip());
mutate();
ok(!!tip() && layer() === retainedLayer, "restore a separately removed tooltip without rebuilding the layer");
bar.move(10);
const oldBar = bar;
player.removeChild(bar);
bar = new Element();
player.appendChild(bar);
mutate(player);
run(frames);
ok(layer() && tip()?.style.display === "none", "old frame cannot appear on the replacement bar");
oldBar.move(10);
ok(frames.size === 0, "old bar no longer handles mouse events");
bar.move(10);
ns.timelineMarkers.clear();
ok(!frames.size && !timers.size && !observers.size && !layer() && !tip(), "clear releases frames, timers, observers and DOM");
video.dispatchEvent(new Event("durationchange"));
ok(!layer(), "no stale draw after clear");
video.duration = NaN;
ns.timelineMarkers.render(video, raw);
ok(!layer(), "unknown duration waits for metadata");
video.duration = 100;
video.dispatchEvent(new Event("loadedmetadata"));
ok(layer()?.children[0].style.left === "10%", "metadata completes a pending draw");
ns.timelineMarkers.clear();
bar = null;
ns.timelineMarkers.render(video, raw);
ok(timers.size === 1 && observers.size === 1, "one bounded wait for absent player controls");
bar = new Element();
player.appendChild(bar);
mutate(player);
ok(layer() && tip() && observers.size === 1 && !timers.size, "bar arrival replaces its wait with one overlay observer");
player.removeChild(bar);
bar = null;
mutate(player);
ok(observers.size === 1 && timers.size === 1, "detaching controls returns to one bounded wait");
ns.timelineMarkers.clear();
ok(!timers.size && !observers.size, "navigation cancels the control wait");

// The bar can supply the duration before video metadata has loaded.
video.duration = NaN;
ns.timelineMarkers.render(video, raw);
bar = new Element();
bar.getAttribute = () => "100";
player.appendChild(bar);
mutate(player);
ok(layer()?.children[0].style.left === "10%", "late bar duration is usable before metadata");
video.duration = 200;
video.dispatchEvent(new Event("durationchange"));
ok(layer()?.children[0].style.left === "5%", "video duration supersedes the earlier bar duration");
ns.timelineMarkers.clear();

video.duration = NaN;
let ariaDuration = null;
bar.getAttribute = () => ariaDuration;
ns.timelineMarkers.render(video, raw);
ariaDuration = "100";
mutate(bar, "aria-valuemax");
ok(layer()?.children[0].style.left === "10%", "late aria-valuemax triggers the first draw");
ariaDuration = "200";
mutate(bar, "aria-valuemax");
bar.move(7);
run(frames);
ok(layer()?.children[0].style.left === "5%" && tip()?.style.display === "block",
   "fallback duration changes move markers and tooltip together");
video.duration = 100;
video.dispatchEvent(new Event("durationchange"));
ok(![...observers].some((o) => o.targets.get(bar)?.attributeFilter),
   "a known video duration stops attribute observation");

// Interaction 10-22 and sponsor 10-23 are skipped as one sponsor segment of 13 s.
ns.i18n.catName = (category) => category;
bar.getBoundingClientRect = () => ({ left: 0, width: 100 });
ns.timelineMarkers.render(video, [{ start: 10, end: 22, category: "interaction" }, { start: 10, end: 23, category: "sponsor" }]);
bar.move(15);
run(frames);
ok(tip()?.textContent === "sponsor \u00b7 0:13", "tooltip names the segment that drives the seek");

const wrapper = new Element();
player.appendChild(wrapper);
wrapper.appendChild(bar);
mutate(player);
wrapper.removeChild(bar);
bar = new Element();
wrapper.appendChild(bar);
mutate(wrapper);
ok(!!layer() && !!tip(), "moving the bar refreshes the observed parents for later replacements");
ns.timelineMarkers.clear();
ok(observers.size === 0, "bar observers disconnected after multiple moves");

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
