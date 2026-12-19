/**
 * popup/popup.js — the toolbar popup. Master on/off, per-category checkboxes
 * (from the shared catalog), skip-stat tiles, and the active-tab video status
 * line. Settings writes are serialized with the options page. Storage events
 * keep the popup's own controls in sync with edits from other pages.
 * There is no popup-to-content messaging; the content script's own onChanged
 * listener applies settings live. The popup uses the `activeTab` permission only
 * to read the active tab's URL (to derive the watch videoId) and shows that
 * video's SponsorBlock status from the shared cache; when that entry is stale it
 * asks the service worker to re-fetch via a GET_SEGMENTS message.
 */

import { SETTINGS_KEY } from "../shared/categories.js";
import { loadPageSettings, mergeSettings } from "../shared/settingsStore.js";
import { initCheckboxes } from "../shared/settingsControls.js";
import { bindStats } from "../shared/statsView.js";
import { t, localizePage, onLanguageChange } from "../shared/i18n.js";
import { cacheKey, wlKey, isFresh } from "../shared/videoCache.js";
import { MSG_GET_SEGMENTS } from "../shared/messaging.js";
import { watchVideoIdFromUrl, statusView } from "./popupStatus.js";

const enabledEl = document.getElementById("enabled");
const categoriesEl = document.getElementById("categories");
const countEl = document.getElementById("skipped-count");
const timeEl = document.getElementById("saved-time");
const statusEl = document.getElementById("video-status");

let settings;
let lang = "en";
let currentVideoId = null; // active tab's watch videoId, or null off a watch page
let lastStatusEntry;       // last read sbseg_ cache entry (undefined until first read)
let lastWhitelisted;       // undefined until first read, null after a missing/removed decision
let cacheVersion = 0;
let refreshId = 0;
let refreshFailed = false;

/**
 * Read a per-video whitelist-decision record into the popup's tri-state: true/false
 * when the record is for the current video, or null (unknown) when it is missing or
 * belongs to a different video.
 * @param {{videoId?:string, whitelisted?:boolean}|null|undefined} wl
 * @param {string|null} videoId - the video the popup is showing.
 * @returns {boolean|null}
 */
function whitelistedOf(wl, videoId) {
  return wl?.videoId === videoId && typeof wl?.whitelisted === "boolean" ? wl.whitelisted : null;
}

/**
 * A cache entry drives a segment-data verdict only while it is FRESH; a stale or
 * missing one reads as null. The initial refresh uses that null to trigger a
 * refetch, while live updates reuse the same freshness rule. Higher-precedence
 * states such as master-off or whitelisted may still render without segment data.
 * @param {object|null|undefined} entry
 * @returns {object|null}
 */
function freshOrNull(entry) {
  return isFresh(entry, currentVideoId, Date.now()) ? entry : null;
}

/**
 * Render the current video's status from its id, fresh segment-cache entry,
 * settings, and recorded whitelist decision. Hidden when the active tab is not a
 * YouTube watch page.
 * @returns {void}
 * @sideEffects Updates the #video-status element's text and hidden state.
 */
function paintStatus() {
  if (!currentVideoId) {
    statusEl.hidden = true;
    return;
  }
  const expired = !!lastStatusEntry && !freshOrNull(lastStatusEntry);
  if (expired) lastStatusEntry = null;
  const entry = refreshFailed ? { status: "error" } : lastStatusEntry;
  const view = statusView(entry, settings, lastWhitelisted);
  let text = t(lang, view.key);
  if (view.count !== null) text += " " + view.count;
  statusEl.textContent = text;
  statusEl.hidden = false;
  // A user action can repaint a popup that has outlived its cache entry.
  // Clearing it first makes this a single on-demand refresh, never a poll.
  if (expired) requestRefresh();
}

/**
 * Ask for a refresh, but only report segments that reached shared storage.
 * The worker may still return usable data to a caller when a cache write
 * failed. Such a popup-only reply never reached the open player.
 */
function requestRefresh() {
  const request = ++refreshId;
  const fail = () => {
    if (request !== refreshId) return;
    refreshFailed = true;
    paintStatus();
  };
  const timer = setTimeout(fail, 10000);
  try {
    chrome.runtime.sendMessage({ type: MSG_GET_SEGMENTS, videoId: currentVideoId }, async (response) => {
      clearTimeout(timer);
      const error = chrome.runtime.lastError;
      if (request !== refreshId) return;
      if (error || !response?.ok || response.videoId !== currentVideoId || response.status === "error") {
        fail();
        return;
      }
      // The reply can precede onChanged, or the worker can hit a warm cache.
      try {
        const key = cacheKey(currentVideoId);
        const readVersion = cacheVersion;
        const obj = await chrome.storage.local.get(key);
        if (readVersion !== cacheVersion) { fail(); return; }
        lastStatusEntry = freshOrNull(obj[key]);
        refreshFailed = !lastStatusEntry;
        paintStatus();
      } catch {
        fail();
      }
    });
  } catch {
    clearTimeout(timer);
    fail();
  }
}

/**
 * Read the active video's segment-cache and whitelist-decision records, then
 * repaint. If the segment entry is missing or stale, ask the service worker to
 * (re)fetch — the storage.onChanged listener repaints when it writes, so opening
 * the popup doubles as a re-check.
 * @returns {Promise<void>}
 * @sideEffects Reads chrome.storage.local; may send a GET_SEGMENTS message.
 */
async function refreshStatus() {
  if (!currentVideoId) {
    paintStatus();
    return;
  }
  const segK = cacheKey(currentVideoId);
  const wlK = wlKey(currentVideoId);
  try {
    // A worker refresh only recovers the segment key. Independently retry
    // the decision on a read failure, respecting any newer onChanged event.
    const obj = await chrome.storage.local.get([segK, wlK]).catch(() =>
      lastWhitelisted === undefined ? chrome.storage.local.get(wlK) : {}
    );
    // Either key may already have changed independently, including a removal.
    if (lastStatusEntry === undefined) lastStatusEntry = freshOrNull(obj[segK]);
    if (lastWhitelisted === undefined) lastWhitelisted = whitelistedOf(obj[wlK], currentVideoId);
  } catch {
    refreshFailed = !lastStatusEntry;
  }
  const missing = !lastStatusEntry;
  paintStatus();
  if (missing) requestRefresh();
}

/**
 * Initialize the popup UI.
 * @returns {Promise<void>}
 * @sideEffects Reads/writes chrome.storage, renders localized controls, adds DOM
 *   listeners, and registers storage/language-change listeners.
 */
async function init() {
  // Don't delay settings listeners or controls while waiting for the active tab.
  const activeTab = chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  settings = await loadPageSettings();
  lang = settings.language;
  localizePage(document, lang);
  const updateStatsLanguage = bindStats(countEl, timeEl, lang);

  const syncCheckboxes = initCheckboxes(categoriesEl, lang, { enabled: enabledEl });
  function syncControls() {
    syncCheckboxes(settings);
    document.body.classList.toggle("disabled", !settings.enabled);
  }
  syncControls();

  document.getElementById("open-settings").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  // Keep the popup's controls and active video in sync with storage.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes[SETTINGS_KEY]) {
      settings = mergeSettings(changes[SETTINGS_KEY].newValue, lang);
      syncControls();
      paintStatus(); // a category/master/min-length change alters what WILL be skipped
    }
    // Repaint only when the current active video's shared cache entry changes.
    // Only a FRESH write drives a segment-data verdict; a prune removal becomes
    // null, after which the higher-precedence states or "checking" apply.
    if (area === "local" && currentVideoId && changes[cacheKey(currentVideoId)]) {
      cacheVersion++;
      lastStatusEntry = freshOrNull(changes[cacheKey(currentVideoId)].newValue || null);
      // Only a usable update answers an outstanding request. A removal
      // invalidates old snapshots but cannot hide a later transport failure.
      if (lastStatusEntry) {
        refreshId++;
        refreshFailed = false;
      }
      paintStatus();
    }
    // Recompute the recorded whitelist decision when it changes for this video
    // (the content script re-stamps after a navigation or a whitelist edit, and
    // clears it at the start of a new navigation -> null/unknown for precedence).
    if (area === "local" && currentVideoId && changes[wlKey(currentVideoId)]) {
      lastWhitelisted = whitelistedOf(changes[wlKey(currentVideoId)].newValue, currentVideoId);
      paintStatus();
    }
  });

  // Re-localize + re-format the saved-time units live on a language switch.
  onLanguageChange(lang, (newLang) => {
    lang = newLang;
    localizePage(document, lang);
    updateStatsLanguage(lang);
    paintStatus();
  });

  const [tab] = await activeTab;
  currentVideoId = watchVideoIdFromUrl(tab?.url);
  paintStatus();
  await refreshStatus();
}

init();
