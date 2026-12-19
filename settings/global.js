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
import { LANGUAGES } from "../shared/languages.js";
import { chooseLanguage, loadSettings, mergeSettings, updateSettings } from "../shared/settingsStore.js";
import { localizePage, onLanguageChange } from "../shared/i18n.js";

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
 * @returns {Promise<void>}
 * @sideEffects Reads/writes chrome.storage, builds category/language controls,
 *   adds DOM listeners, and registers storage/language-change listeners.
 */
export async function initGlobal() {
  let settings = await loadSettings();

  const langEl = document.getElementById("ui-language");
  const enabledEl = document.getElementById("enabled");
  const markersEl = document.getElementById("show-timeline-markers");
  const noticeEl = document.getElementById("show-skip-notice");
  const minEl = document.getElementById("min-length");
  const catsEl = document.getElementById("categories");

  const syncCheckboxes = initCheckboxes(catsEl, settings.language, {
    enabled: enabledEl, showTimelineMarkers: markersEl, showSkipNotice: noticeEl
  }, flashSaved);

  /** Only the number field can contain uncommitted keystrokes. */
  function syncControls() {
    syncCheckboxes(settings);
    if (document.activeElement !== minEl) minEl.value = String(settings.minSegmentLength || 0);
  }

  // Language selector: populate from the shipped languages (endonym labels),
  // reflect the effective language, and persist an explicit choice on change.
  // The write triggers storage.onChanged -> onLanguageChange (below), which
  // re-localizes the page.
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
    await chooseLanguage(langEl.value);
    flashSaved();
  });

  syncControls();
  minEl.addEventListener("change", async () => {
    let v = parseInt(minEl.value, 10);
    if (!Number.isFinite(v) || v < 0) v = 0;
    minEl.value = String(v);
    await updateSettings((s) => {
      s.minSegmentLength = v;
    });
    flashSaved();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes[SETTINGS_KEY]) {
      settings = mergeSettings(changes[SETTINGS_KEY].newValue, langEl.value);
      syncControls();
    }
  });

  // Re-localize the static page + category labels (data-i18n) live when the
  // effective language changes. The selector and page text always move together.
  onLanguageChange(settings.language, (lang) => {
    langEl.value = lang;
    localizePage(document, lang);
  });
}
