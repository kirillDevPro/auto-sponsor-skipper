/**
 * settings/global.js — the General + Categories sections of the options page:
 * the master enable toggle, timeline-marker toggle, skip-notice toggle,
 * language selector, minimum-segment-length input, and per-category checkboxes.
 *
 * options_ui uses open_in_tab, so this page can live for a long time. Every
 * write uses the read-fresh serialized settings helpers so it does not write a
 * long-lived stale snapshot over a popup change. A chrome.storage.onChanged
 * listener refreshes the controls when settings change elsewhere.
 */

import { SETTINGS_KEY } from "../shared/categories.js";
import { initCheckboxes } from "../shared/settingsControls.js";
import { saveChange } from "../shared/saveFeedback.js";
import { LANGUAGES } from "../shared/languages.js";
import { chooseLanguage, mergeSettings, updateSettings } from "../shared/settingsStore.js";

let savedTimer;

/**
 * Briefly flash a "Saved" indicator next to the general controls.
 * @returns {void}
 * @sideEffects Toggles the indicator class and schedules its removal.
 */
function flashSaved() {
  const el = document.getElementById("general-saved");
  el.classList.add("show");
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => el.classList.remove("show"), 1200);
}

/**
 * Wire the General + Categories sections.
 * @param {object} settings - initial page snapshot.
 * @returns {(language: string) => void} update the language picker.
 * @sideEffects Reads/writes chrome.storage, builds category/language controls,
 *   adds DOM listeners, and registers storage/language-change listeners.
 */
export function initGlobal(settings) {
  const langEl = document.getElementById("ui-language");
  const enabledEl = document.getElementById("enabled");
  const markersEl = document.getElementById("show-timeline-markers");
  const noticeEl = document.getElementById("show-skip-notice");
  const minEl = document.getElementById("min-length");
  const catsEl = document.getElementById("categories");
  let language = settings.language;
  let pendingLength = 0;

  const syncCheckboxes = initCheckboxes(catsEl, settings.language, {
    enabled: enabledEl, showTimelineMarkers: markersEl, showSkipNotice: noticeEl
  }, flashSaved);

  /** Only the number field can contain uncommitted keystrokes. */
  function syncControls() {
    syncCheckboxes(settings);
    if (!pendingLength && document.activeElement !== minEl) minEl.value = String(settings.minSegmentLength);
  }

  // Language selector: populate from the shipped languages (endonym labels),
  // reflect the effective language, and persist an explicit choice on change.
  for (const { code, name } of LANGUAGES) {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = name;
    langEl.append(opt);
  }
  langEl.value = settings.language;
  langEl.addEventListener("change", async () => {
    // chooseLanguage, not updateSettings: this is the call that records an
    // explicit choice, which from here on outranks the browser-locale hint.
    const choice = langEl.value;
    if (await saveChange(() => chooseLanguage(choice))) flashSaved();
    else if (langEl.value === choice) langEl.value = language;
  });

  syncControls();
  minEl.addEventListener("change", async () => {
    const number = Number(minEl.value);
    const seconds = Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : 0;
    minEl.value = String(seconds);
    pendingLength++;
    const saved = await saveChange(() => updateSettings((s) => { s.minSegmentLength = seconds; }));
    pendingLength--;
    if (saved) flashSaved();
    else if (!pendingLength && minEl.value === String(seconds)) minEl.value = String(settings.minSegmentLength);
  });
  minEl.addEventListener("blur", () => {
    if (!pendingLength) minEl.value = String(settings.minSegmentLength);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes[SETTINGS_KEY]) {
      settings = mergeSettings(changes[SETTINGS_KEY].newValue, langEl.value);
      syncControls();
    }
  });

  return (lang) => { language = lang; langEl.value = lang; };
}
