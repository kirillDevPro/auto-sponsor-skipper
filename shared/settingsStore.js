/**
 * shared/settingsStore.js — ES-module storage helpers shared by the popup and
 * the options page (both module contexts). The content script tree is classic
 * and keeps its own read path in content/settingsClient.js; this module is the
 * single read/write surface for the two UI pages.
 */

import {
  DEFAULT_SETTINGS,
  LANG_HINT_KEY,
  SETTINGS_KEY,
  WHITELIST_KEY
} from "./categories.js";
import { MSG_RESET_STATS } from "./messaging.js";

/**
 * Merge a stored (possibly partial) settings object over DEFAULT_SETTINGS.
 * @param {object|null|undefined} stored - value read from chrome.storage.sync.
 * @param {string|null|undefined} [langHint] - the browser-locale language hint
 *   recorded at install (chrome.storage.local LANG_HINT_KEY). Used ONLY when the
 *   user has never picked a language; an explicit stored.language always wins.
 * @returns {object} complete settings object for UI surfaces.
 * @sideEffects None.
 */
export function mergeSettings(stored, langHint) {
  const s = stored || {};
  return {
    enabled: s.enabled !== undefined ? s.enabled : DEFAULT_SETTINGS.enabled,
    categories: Object.assign({}, DEFAULT_SETTINGS.categories, s.categories || {}),
    minSegmentLength:
      typeof s.minSegmentLength === "number"
        ? s.minSegmentLength
        : DEFAULT_SETTINGS.minSegmentLength,
    showTimelineMarkers:
      typeof s.showTimelineMarkers === "boolean"
        ? s.showTimelineMarkers
        : DEFAULT_SETTINGS.showTimelineMarkers,
    showSkipNotice:
      typeof s.showSkipNotice === "boolean"
        ? s.showSkipNotice
        : DEFAULT_SETTINGS.showSkipNotice,
    // Explicit choice > browser-locale hint > English.
    language:
      typeof s.language === "string"
        ? s.language
        : typeof langHint === "string"
          ? langHint
          : DEFAULT_SETTINGS.language
  };
}

/** A missing local language hint must not prevent a synced read or write. */
async function readHint(onFailure) {
  try {
    const local = await chrome.storage.local.get(LANG_HINT_KEY);
    return local[LANG_HINT_KEY];
  } catch {
    return onFailure;
  }
}

/** Read the raw settings and optional hint together, preserving their origins. */
async function readSettings(onHintFailure) {
  const [synced, hint] = await Promise.all([chrome.storage.sync.get(SETTINGS_KEY), readHint(onHintFailure)]);
  return { raw: synced[SETTINGS_KEY], hint };
}

/**
 * Load merged settings: the synced settings object, plus the local browser-locale
 * language hint that applies until the user picks a language.
 * @param {string} [onHintFailure] - keep an open page's language if the read
 *   fails. A successful read with no hint still restores the default.
 * @returns {Promise<object>} complete settings object.
 * @sideEffects Reads chrome.storage.sync and chrome.storage.local.
 */
export async function loadSettings(onHintFailure) {
  const { raw, hint } = await readSettings(onHintFailure);
  return mergeSettings(raw, hint);
}

/**
 * Take one startup snapshot for a UI page. An event received while waiting
 * for the other storage area supersedes that part of the snapshot.
 * @returns {Promise<object>}
 */
export async function loadPageSettings() {
  let latestSync, latestHint;
  const capture = (changes, area) => {
    if (area === "sync" && changes[SETTINGS_KEY]) latestSync = changes[SETTINGS_KEY];
    if (area === "local" && changes[LANG_HINT_KEY]) latestHint = changes[LANG_HINT_KEY];
  };
  chrome.storage.onChanged.addListener(capture);
  try {
    const { raw, hint } = await readSettings();
    return mergeSettings(latestSync ? latestSync.newValue : raw, latestHint ? latestHint.newValue : hint);
  } finally {
    chrome.storage.onChanged.removeListener(capture);
  }
}

// Web Locks coordinate a read-modify-write across extension pages. The local
// queue retains per-page ordering in runtimes without a lock manager.
const localQueues = new Map();

/**
 * Serialize changes to one storage item, keeping different items independent.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
function serializeWrite(key, operation) {
  const locks = globalThis.navigator?.locks;
  if (locks?.request) return locks.request(key, operation);
  const run = (localQueues.get(key) || Promise.resolve()).then(operation);
  localQueues.set(key, run.catch(() => {}));
  return run;
}

/**
 * Read the CURRENT settings from storage, apply `mutate` to that fresh copy,
 * and write its persistable fields back while holding the settings lock.
 * Capture the input at event time and mutate only the field that changed.
 * @param {(settings: object) => void} mutate
 * @returns {Promise<object>} the resolved settings after mutation.
 * @sideEffects Reads chrome.storage.sync and chrome.storage.local, then writes
 *   chrome.storage.sync while holding the settings lock.
 */
export function updateSettings(mutate) {
  return writeSettings(mutate, false);
}

/**
 * Persist an EXPLICIT language choice. Separate from updateSettings because a
 * write of the language field is the one thing that must survive the
 * hint-stripping below — this is the call that turns a hint into a choice.
 * @param {string} code - a shipped language code.
 * @returns {Promise<object>} the resolved settings after the explicit choice.
 * @sideEffects Reads chrome.storage.sync and chrome.storage.local, then writes
 *   chrome.storage.sync while holding the settings lock.
 */
export function chooseLanguage(code) {
  return writeSettings((s) => {
    s.language = code;
  }, true);
}

/**
 * The shared body of updateSettings/chooseLanguage.
 *
 * The subtlety is what gets STORED. mergeSettings resolves the browser-locale
 * hint so the caller sees the language actually on screen, but that resolved
 * value must not be written back: the hint is machine-local, and persisting it
 * into the synced settings item would push this browser's locale onto the
 * user's other machines the first time they toggled any unrelated checkbox.
 * So unless the user has an explicit choice — already stored, or being made by
 * this very call — the language field is dropped before the write, leaving the
 * hint to keep applying per machine.
 * @param {(settings: object) => void} mutate
 * @param {boolean} explicitLanguage - true when this write IS a language choice.
 * @returns {Promise<object>} the resolved settings (language included).
 * @sideEffects Reads chrome.storage.sync and chrome.storage.local, then writes
 *   chrome.storage.sync while holding the settings lock.
 */
function writeSettings(mutate, explicitLanguage) {
  return serializeWrite(SETTINGS_KEY, async () => {
    const { raw, hint } = await readSettings();
    const hadExplicitLanguage = !!(raw && typeof raw.language === "string");
    const settings = mergeSettings(raw, hint);
    mutate(settings);

    const toStore = Object.assign({}, settings);
    if (!explicitLanguage && !hadExplicitLanguage) delete toStore.language;
    await chrome.storage.sync.set({ [SETTINGS_KEY]: toStore });
    return settings;
  });
}

/**
 * Bind one page-lifetime view to a local record. Subscribe before reading
 * so a pending snapshot can never undo a more recent change or removal.
 * @param {string} key
 * @param {(value: any) => void} render
 * @returns {void}
 */
export function observeLocal(key, render) {
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[key]) return;
    changed = true;
    render(changes[key].newValue);
  });
  chrome.storage.local.get(key).then((obj) => {
    if (!changed) render(obj[key]);
  }).catch((error) => console.warn("[AutoSponsorSkipper] local read failed", error));
}

/**
 * Order a reset with skips and Undo actions from every open tab.
 * @returns {Promise<void>}
 * @throws If the worker could not commit the reset.
 */
export async function resetStats() {
  const reply = await chrome.runtime.sendMessage({ type: MSG_RESET_STATS });
  if (!reply?.ok) throw new Error("Could not reset skip statistics");
}

/**
 * Load the channel whitelist from chrome.storage.local.
 * @returns {Promise<string[]>} the channel whitelist.
 * @sideEffects Reads chrome.storage.local.
 */
async function loadWhitelist() {
  const obj = await chrome.storage.local.get(WHITELIST_KEY);
  return obj[WHITELIST_KEY] || [];
}

/**
 * Read the CURRENT whitelist, transform it, and write it back — serialized and
 * read-fresh so two open options tabs can't clobber each other's edits.
 * @param {(list: string[]) => string[]} transform - returns the new array.
 * @returns {Promise<string[]>} the written whitelist.
 * @sideEffects Reads and writes chrome.storage.local through the serialized chain.
 */
export function updateWhitelist(transform) {
  return serializeWrite(WHITELIST_KEY, async () => {
    const list = await loadWhitelist();
    const next = transform(list.slice()) || [];
    await chrome.storage.local.set({ [WHITELIST_KEY]: next });
    return next;
  });
}
