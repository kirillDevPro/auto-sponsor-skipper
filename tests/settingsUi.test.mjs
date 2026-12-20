// Headless: exercise the real popup and options event handlers while another
// extension page controls the write lock. Run: node tests/settingsUi.test.mjs
import { DEFAULT_SETTINGS } from "../shared/categories.js";
import { loadPageSettings } from "../shared/settingsStore.js";
import { cacheKey, wlKey } from "../shared/videoCache.js";
import en from "../shared/messages/en.js";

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
    const classes = new Set();
    return {
      style: {}, dataset: {}, classList: {
        add(key) { classes.add(key); },
        remove(key) { classes.delete(key); },
        toggle(key, on) { if (on) classes.add(key); else classes.delete(key); },
        contains(key) { return classes.has(key); }
      },
      set id(value) { this.name = value; nodes[value] = this; }, get id() { return this.name; },
      addEventListener(type, fn) { events[type] = fn; },
      dispatch(type) { return events[type]?.({ target: this }); },
      setCustomValidity(message) { this.validationMessage = message; },
      reportValidity() {},
      children: [],
      set textContent(value) { this.text = value; this.children = []; },
      get textContent() { return this.text; },
      setAttribute(key, value) { this[key] = value; },
      append(...children) { this.children.push(...children); }
    };
  }
  globalThis.document = {
    documentElement: {}, activeElement: null, body: element(), querySelectorAll: () => [],
    createElement: element, getElementById: (id) => nodes[id] ??= Object.assign(element(), { hidden: id === "save-error" })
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
  if (page === "options") await import("../settings/settings.js");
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
  if (page === "options") {
    const min = h.nodes["min-length"];
    document.activeElement = min;
    min.value = "1e2";
    await min.dispatch("change");
    ok(h.stored.settings.minSegmentLength === 100, "number input honors exponent notation");
    await h.sync.set({ settings: { ...h.stored.settings, minSegmentLength: 25 } });
    ok(min.value === "100", "an external edit leaves a focused number field alone");
    document.activeElement = null;
    min.dispatch("blur");
    ok(min.value === "25", "a number field reflects external changes on blur");
  }
  h.sync.set = async () => { throw new Error("quota"); };
  h.nodes["cat-intro"].checked = true;
  await h.nodes["cat-intro"].dispatch("change");
  ok(!h.nodes["cat-intro"].checked, page + ": rejected write restores the confirmed state");
  ok(h.nodes["save-error"]?.hidden === false, page + ": storage failure is visible");
  if (page === "options") {
    const min = h.nodes["min-length"];
    min.value = "7";
    const picker = h.nodes["ui-language"];
    picker.value = "ru";
    const wl = h.nodes["wl-input"];
    wl.value = "@owner";
    chrome.runtime = { async sendMessage() { return { ok: false }; } };
    chrome.storage.local.set = async () => { throw new Error("quota"); };
    const results = await Promise.allSettled([min.dispatch("change"), picker.dispatch("change"),
      h.nodes["wl-add"].dispatch("click"), h.nodes["stat-reset"].dispatch("click")]);
    ok(results.every((r) => r.status === "fulfilled"), "failed form writes never escape as unhandled rejections");
    ok(min.value === "25" && picker.value === "pl", "failed length and language writes restore confirmed values");
    ok(wl.value === "@owner", "failed channel add preserves the input for retry");
  }
}

// Reset is acknowledged by the worker. A failed reset must not clear the UI.
{
  const h = harness();
  await import("../settings/settings.js?reset");
  await tick();
  h.publish({ skipStats: { newValue: { count: 6, seconds: 100 } } }, "local");
  const reset = () => h.nodes["stat-reset"].dispatch("click");
  chrome.runtime = { async sendMessage() { return { ok: false }; } };
  await reset();
  ok(!h.nodes["save-error"].hidden && h.nodes["stat-count"].textContent === "6",
     "failed reset keeps the displayed count and shows an alert");
  chrome.runtime.sendMessage = async () => {
    h.publish({ skipStats: { newValue: { count: 0, seconds: 0 } } }, "local");
    return { ok: true };
  };
  await reset();
  ok(h.nodes["save-error"].hidden && h.nodes["stat-count"].textContent === "0",
     "successful reset retry clears the alert and shows the new count");
}

// The write can resolve after Chrome already delivered a newer settings event.
{
  const h = harness();
  await import("../settings/settings.js?confirmation");
  await tick();
  await h.unlock();
  const { enabled, "min-length": min } = h.nodes;
  const write = h.sync.set;
  h.sync.set = async (result) => {
    await write(result);
    await write({ settings: { ...result.settings, enabled: true, minSegmentLength: 25 } });
  };
  enabled.checked = false;
  await enabled.dispatch("change");
  ok(enabled.checked && h.stored.settings.enabled, "late checkbox completion respects the latest sync event");
  min.value = "7";
  const pending = min.dispatch("change");
  min.dispatch("blur");
  await pending;
  ok(min.value === "25" && h.stored.settings.minSegmentLength === 25,
     "late number completion respects an external update after blur");
  h.sync.set = async () => { throw new Error("quota"); };
  enabled.checked = false;
  await enabled.dispatch("change");
  ok(!h.nodes["general-saved"].classList.contains("show") && !h.nodes["save-error"].hidden,
     "failure removes the previous success indicator");
  h.sync.set = write;
  enabled.checked = false;
  await enabled.dispatch("change");
  ok(h.nodes["general-saved"].classList.contains("show") && h.nodes["save-error"].hidden,
     "successful retry dismisses the storage alert");
  let writes = 0;
  h.sync.set = async (result) => {
    if (!writes++) throw new Error("quota");
    await write(result);
  };
  min.value = "7";
  const failed = min.dispatch("change");
  min.dispatch("blur");
  enabled.checked = true;
  await Promise.all([failed, enabled.dispatch("change")]);
  ok(!h.nodes["save-error"].hidden && !h.nodes["general-saved"].classList.contains("show") &&
     min.value === "25" && h.stored.settings.enabled, "another successful field cannot hide the failed edit");
  min.value = "7";
  await min.dispatch("change");
  ok(h.nodes["save-error"].hidden && h.nodes["general-saved"].classList.contains("show"),
     "retry of the failed field clears its own error");
  h.sync.set = async (result) => { h.stored.settings = result.settings; };
  min.value = "8";
  await min.dispatch("change");
  min.dispatch("blur");
  ok(min.value === "8", "a completed write is visible before a delayed onChanged");
}

// The list rebuilds all of its buttons after every successful edit.
{
  const h = harness();
  let channels = ["@alpha", "@beta"];
  let reject = true;
  chrome.storage.local.get = async (key) => key === "channelWhitelist" ? { channelWhitelist: channels } : {};
  chrome.storage.local.set = async (obj) => {
    if (reject) { reject = false; throw new Error("quota"); }
    channels = obj.channelWhitelist;
    h.publish({ channelWhitelist: { newValue: channels } }, "local");
  };
  await import("../settings/settings.js?remove");
  await tick();
  await h.unlock();
  const remove = (i) => h.nodes["wl-list"].children[i].children[1].dispatch("click");
  await remove(0);
  await remove(1);
  ok(channels.join() === "@alpha" && !h.nodes["save-error"].hidden,
     "removing a different channel keeps the first error visible");
  await remove(0);
  ok(!channels.length && h.nodes["save-error"].hidden,
     "retry on a rebuilt remove button clears the channel's error");
}

// Startup must observe changes even while an unrelated read is pending.
for (const page of ["options", "popup"]) {
  const h = harness();
  delete h.stored.settings.language;
  const reads = [];
  let releaseStats, releaseTab;
  const original = h.sync.get;
  h.sync.get = (key) => { reads.push(key); return original(); };
  chrome.storage.local.get = async (key) => {
    reads.push(key);
    if (key === "skipStats") {
      await new Promise((resolve) => { releaseStats = resolve; });
      return { skipStats: { count: 3, seconds: 50 } };
    }
    return key === "languageHint" ? { languageHint: "uk" } : {};
  };
  chrome.tabs.query = () => new Promise((resolve) => { releaseTab = () => resolve([]); });
  if (page === "options") await import("../settings/settings.js?startup");
  else await import("../popup/popup.js?startup");
  await tick();
  ok(reads.filter((k) => k === "settings").length === 1 && reads.filter((k) => k === "languageHint").length === 1,
     page + ": startup reads synced settings and local hint once");
  if (page === "options") ok(reads.length === 4, "options: only four startup reads including whitelist and stats");
  h.publish({ skipStats: { newValue: { count: 42, seconds: 180 } } }, "local");
  await h.sync.set({ settings: { ...h.stored.settings, enabled: false, language: "pl" } });
  releaseTab?.();
  releaseStats?.();
  await tick();
  ok(document.documentElement.lang === "pl" && h.nodes.enabled.checked === false,
     page + ": settings arriving during startup reach the UI");
  const count = h.nodes[page === "options" ? "stat-count" : "skipped-count"];
  ok(count?.textContent === "42", page + ": a late stats snapshot cannot replace a live update");
  h.publish({ skipStats: { newValue: { count: 43, seconds: 240 } } }, "local");
  ok(count?.textContent === "43", page + ": live stats update while the page stays open");
  h.publish({ skipStats: { oldValue: { count: 43, seconds: 240 } } }, "local");
  ok(count?.textContent === "0", page + ": removing stats clears both views");
}

// Even changes delivered in the middle of the initial two-area read win.
{
  const h = harness();
  let release;
  chrome.storage.local.get = () => new Promise((resolve) => { release = resolve; });
  const loading = loadPageSettings();
  h.publish({ settings: { newValue: { enabled: false } } }, "sync");
  h.publish({ languageHint: { newValue: "pl" } }, "local");
  release({ languageHint: "ru" });
  const page = await loading;
  ok(page.language === "pl" && page.enabled === false, "both startup snapshots yield to newer events");
  const removal = loadPageSettings();
  h.publish({ settings: { oldValue: h.stored.settings } }, "sync");
  h.publish({ languageHint: { oldValue: "ru" } }, "local");
  release({ languageHint: "ru" });
  ok((await removal).language === "en", "a removal during startup also supersedes stale storage");
}

// Segment and decision events are independent, including removal. A late
// two-key local.get must not overwrite either live value with its snapshot.
const videoId = "5GKIUKsrnKo";
const seg = cacheKey(videoId), wl = wlKey(videoId);
const found = { videoId, fetchedAt: Date.now(), status: "found",
  segments: [{ start: 10, end: 30, category: "sponsor" }] };
const allowed = { videoId, whitelisted: false };
for (const [name, change, snapshot, expected] of [
  ["new-list", { [wl]: { newValue: { videoId, whitelisted: true } } },
    { [seg]: found, [wl]: allowed }, en.popup_status_whitelisted],
  ["removed-list", { [wl]: { oldValue: allowed } },
    { [seg]: found, [wl]: allowed }, en.popup_status_checking],
  ["new-segments", { [seg]: { newValue: found } },
    { [seg]: { ...found, status: "empty", segments: [] }, [wl]: allowed }, en.popup_status_will_skip + " 1"],
  ["invalid-list", {}, { [seg]: found, [wl]: { videoId } }, en.popup_status_checking],
  ["transport", {}, { [wl]: allowed }, en.popup_status_error],
  ["throw", {}, { [wl]: allowed }, en.popup_status_error],
  ["fresh-write", {}, { [wl]: allowed }, en.popup_status_will_skip + " 1"],
  ["late-error", {}, { [wl]: allowed }, en.popup_status_will_skip + " 1"],
  ["prune-error", {}, { [wl]: allowed }, en.popup_status_error],
  ["error-prune", {}, { [wl]: allowed }, en.popup_status_error],
  ["listed-error", {}, { [wl]: { ...allowed, whitelisted: true } }, en.popup_status_whitelisted],
  ["failed-write", {}, { [wl]: allowed }, en.popup_status_error]
]) {
  const h = harness();
  let release;
  chrome.tabs.query = async () => [{ url: "https://www.youtube.com/watch?v=" + videoId }];
  chrome.storage.local.get = async (keys) => {
    if (name === "fresh-write" && keys === seg) return { [seg]: found };
    if (!Array.isArray(keys)) return {};
    return new Promise((resolve) => { release = () => resolve(snapshot); });
  };
  chrome.runtime = {
    sendMessage(_request, done) {
      if (name === "throw") throw new Error("worker unavailable");
      if (name === "late-error") h.publish({ [seg]: { newValue: found } }, "local");
      if (name === "prune-error") h.publish({ [seg]: { oldValue: found } }, "local");
      if (name === "error-prune") {
        done(undefined);
        h.publish({ [seg]: { oldValue: found } }, "local");
        return;
      }
      if (name === "failed-write" || name === "fresh-write") {
        done({ ok: true, videoId, status: found.status, segments: found.segments });
      }
      else done(undefined);
    }
  };
  await import("../popup/popup.js?" + name);
  await tick();
  h.publish(change, "local");
  release();
  await tick();
  ok(h.nodes["video-status"].textContent === expected, "popup status after " + name);
}

// If the first combined read fails, segment events alone cannot restore the
// whitelist decision. A separate read must still yield to a newer removal.
for (const removed of [false, true]) {
  const h = harness();
  let requests = 0;
  chrome.tabs.query = async () => [{ url: "https://www.youtube.com/watch?v=" + videoId }];
  chrome.storage.local.get = async (keys) => {
    if (Array.isArray(keys)) throw new Error("transient read failure");
    if (keys === wl && removed) h.publish({ [wl]: { oldValue: allowed } }, "local");
    if (keys === wl) return { [wl]: allowed };
    if (keys === seg) return { [seg]: found };
    return {};
  };
  chrome.runtime = { sendMessage(_request, done) {
    requests++;
    h.publish({ [seg]: { newValue: found } }, "local");
    done({ ok: true, videoId, status: "found", segments: found.segments });
  } };
  await import("../popup/popup.js?recover=" + removed);
  await tick();
  const expected = removed ? en.popup_status_checking : en.popup_status_will_skip + " 1";
  ok(h.nodes["video-status"].textContent === expected, "recover separate decision, removal = " + removed);
  ok(requests === 1, "recovery performs exactly one segment lookup, removal = " + removed);
}

// An entry can expire while the popup stays open. Recheck on the next
// repaint, without polling or repeatedly requesting while it is pending.
{
  const h = harness();
  const clock = Date.now;
  let now = clock();
  Date.now = () => now;
  chrome.tabs.query = async () => [{ url: "https://www.youtube.com/watch?v=" + videoId }];
  chrome.storage.local.get = async (keys) => Array.isArray(keys)
    ? { [wl]: allowed, [seg]: { videoId, fetchedAt: now, status: "empty", segments: [] } } : {};
  let requests = 0, finish;
  chrome.runtime = { sendMessage(msg, done) { requests++; finish = done; } };
  await import("../popup/popup.js?expire");
  await tick();
  ok(h.nodes["video-status"].textContent === en.popup_status_none && requests === 0, "fresh empty needs no request");
  now += 91000;
  await h.sync.set({ settings: { ...h.stored.settings, enabled: false } });
  await h.sync.set({ settings: { ...h.stored.settings, enabled: true } });
  ok(requests === 1, "an expired entry triggers one on-demand refresh");
  finish?.(undefined);
  ok(h.nodes["video-status"].textContent === en.popup_status_error, "a failed expiry refresh does not hang");
  Date.now = clock;
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
