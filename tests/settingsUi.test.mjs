// Headless: exercise the real popup and options event handlers while another
// extension page controls the write lock. Run: node tests/settingsUi.test.mjs
import { DEFAULT_SETTINGS } from "../shared/categories.js";
import { initGlobal } from "../settings/global.js";

let fails = 0;
const ok = (condition, name) => {
  if (!condition) fails++;
  console.log(condition ? "[PASS]" : "[FAIL]", name);
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function harness() {
  const nodes = {}, listeners = new Set();
  function element() {
    const events = {};
    return {
      style: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} },
      set id(value) { this.name = value; nodes[value] = this; }, get id() { return this.name; },
      addEventListener(type, fn) { events[type] = fn; },
      dispatch(type) { return events[type]?.({ target: this }); },
      append() {}
    };
  }
  globalThis.document = {
    documentElement: {}, activeElement: null, body: element(), querySelectorAll: () => [],
    createElement: element, getElementById: (id) => nodes[id] ??= element()
  };
  const stored = { settings: structuredClone(DEFAULT_SETTINGS) };
  const publish = (changes, area) => { for (const fn of listeners) fn(changes, area); };
  const sync = {
    async get() { return structuredClone(stored); },
    async set({ settings }) {
      const oldValue = stored.settings;
      stored.settings = structuredClone(settings);
      publish({ settings: { oldValue, newValue: stored.settings } }, "sync");
    }
  };
  globalThis.chrome = {
    storage: {
      sync, local: { async get() { return {}; } },
      onChanged: { addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); } }
    },
    tabs: { async query() { return []; } }
  };
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let queue = held;
  if (!globalThis.navigator) globalThis.navigator = {};
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request(_key, operation) { queue = queue.then(operation, operation); return queue; }
  } });
  return { nodes, stored, sync, publish, async unlock() { release(); await queue; await tick(); } };
}

for (const page of ["options", "popup"]) {
  const h = harness();
  if (page === "options") await initGlobal();
  else await import("../popup/popup.js");
  await tick();
  const ids = ["enabled", "cat-intro"];
  if (page === "options") ids.push("show-skip-notice", "show-timeline-markers");
  const pending = [];
  for (const id of ids) {
    const input = h.nodes[id];
    input.checked = !input.checked;
    pending.push(input.dispatch("change"));
  }
  // An unrelated external write used to reset all of the local controls
  // before their queued mutations sampled the new checkbox values.
  await h.sync.set({ settings: { ...h.stored.settings, language: "pl" } });
  await tick();
  await h.unlock();
  await Promise.all(pending);
  const saved = h.stored.settings;
  ok(!saved.enabled && !h.nodes.enabled.checked, page + ": captured master switch survives waiting");
  ok(saved.categories.intro && h.nodes["cat-intro"].checked, page + ": queued category change survives waiting");
  ok(saved.language === "pl", page + ": unrelated language choice preserved");
  if (page === "options") {
    ok(!saved.showSkipNotice, "options: captured notice flag");
    ok(!saved.showTimelineMarkers, "options: captured timeline flag");
  }
  document.activeElement = h.nodes["cat-intro"];
  await h.sync.set({ settings: { ...saved, categories: { ...saved.categories, intro: false } } });
  await tick();
  ok(!h.nodes["cat-intro"].checked, page + ": external edits update focused checkboxes");
  let release, reads = 0;
  const original = chrome.storage.local.get;
  chrome.storage.local.get = async () => {
    if (++reads === 1) await new Promise((resolve) => { release = resolve; });
    return {};
  };
  await h.sync.set({ settings: { ...h.stored.settings, enabled: true } });
  await h.sync.set({ settings: { ...h.stored.settings, enabled: false } });
  await tick();
  release?.();
  await tick();
  ok(!h.nodes.enabled.checked, page + ": a late storage read cannot restore the first toggle");
  ok(!reads, page + ": explicit-language toggle needs no local re-read");
  chrome.storage.local.get = original;
  h.sync.set = async () => { throw new Error("quota"); };
  h.nodes["cat-intro"].checked = true;
  await h.nodes["cat-intro"].dispatch("change");
  ok(!h.nodes["cat-intro"].checked, page + ": rejected write restores the confirmed state");
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
