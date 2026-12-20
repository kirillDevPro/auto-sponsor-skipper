// Headless: keyboard navigation and shared theme/label contracts.
// Run: node tests/accessibility.test.mjs
import { readFileSync } from "node:fs";
import { initTabs } from "../settings/tabs.js";

let fails = 0;
const ok = (condition, name) => {
  if (!condition) fails++;
  console.log(condition ? "[PASS]" : "[FAIL]", name);
};
const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const tokens = (file) => read(file).match(/:root\s*\{[^}]+\}/)?.[0];
const settings = read("settings/settings.html");
const popup = read("popup/popup.html");
const popupStyles = read("popup/popup.css");
ok(tokens("popup/popup.css") && tokens("popup/popup.css") === tokens("settings/settings.css"),
   "popup and options share identical dark theme tokens");
ok(popup.includes('aria-labelledby="master-label"') && popup.includes('id="master-label"') &&
   popup.includes('data-i18n="popup_enabled"'), "the master switch has a localized accessible name");
ok(popupStyles.includes("input:focus-visible + .slider"), "the master switch shows keyboard focus");
ok(/\bhtml\s*\{[^}]*overflow-y:\s*auto\b/.test(popupStyles) &&
   /\bbody\s*\{[^}]*max-width:\s*100%/.test(popupStyles),
   "a height-limited popup scrolls to the settings button and leaves room for the scrollbar");
ok(settings.includes('aria-labelledby="whitelist-title"') && settings.includes('id="whitelist-title"'),
   "the whitelist editor has a visible label");
ok(settings.includes('aria-describedby="min-length-hint"') && settings.includes('id="min-length-hint"'),
   "the number field is associated with its hint");

// YouTube can start its own ad immediately after the extension seeks.
// The tooltip sets display inline, so its visibility must be gated separately.
const noticeStyles = read("content/skipNotice.css");
const timelineStyles = read("content/timeline.css");
for (const state of [".ad-showing", ".ytp-ad-player-overlay"]) {
  const hidden = (css, target, declaration) => css.split("}").some((rule) => {
    const [selector, body] = rule.split("{");
    return selector.includes(state) && selector.includes(target) && declaration.test(body);
  });
  ok(hidden(noticeStyles, ".sbskip-notice", /display:\s*none/),
     state + " hides Undo while the player cannot accept it");
  ok([".sbskip-marker-layer", ".sbskip-tip"].every((target) =>
    hidden(timelineStyles, target, /visibility:\s*hidden/)),
    state + " hides main-video markers and their tooltip");
}

let focused;
function tabElement(name, active) {
  const handlers = {};
  const attributes = { "aria-selected": String(active) };
  return {
    dataset: { tab: name, panel: name },
    classList: {
      contains: () => active,
      toggle(_name, on) { active = on; }
    },
    get active() { return active; },
    setAttribute(key, value) { attributes[key] = value; },
    getAttribute(key) { return attributes[key]; },
    focus() { focused = this; },
    addEventListener(type, fn) { handlers[type] = fn; },
    click() { handlers.click(); },
    keydown(key) {
      let prevented = false;
      handlers.keydown?.({ key, preventDefault() { prevented = true; } });
      return prevented;
    }
  };
}
const pair = () => [tabElement("settings", true), tabElement("statistics", false)];
const tabs = pair(), panels = pair();
globalThis.document = { querySelectorAll: (selector) => selector === ".tabs .tab" ? tabs : panels };
initTabs();
function selected(index) {
  return tabs.every((tab, i) => tab.active === (i === index) && panels[i].active === tab.active &&
    tab.getAttribute("aria-selected") === String(tab.active) && tab.tabIndex === (tab.active ? 0 : -1));
}
ok(selected(0), "only the selected tab is in keyboard sequence");
for (const [from, key, to] of [[0, "ArrowRight", 1], [1, "ArrowRight", 0], [0, "ArrowLeft", 1],
  [1, "Home", 0], [0, "End", 1]]) {
  ok(tabs[from].keydown(key) && focused === tabs[to] && selected(to),
     key + " from " + from + " moves focus and selection together");
}
ok(!tabs[1].keydown("Tab") && selected(1), "Tab can leave the tab list");
tabs[0].click();
ok(selected(0), "mouse selection also updates tab order");

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
