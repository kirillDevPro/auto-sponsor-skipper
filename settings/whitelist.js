/**
 * settings/whitelist.js — the channel-whitelist editor. Stored channel ids
 * match what content/channel.js reads from the DOM ("@handle", "channel/UC...",
 * "c/name", "user/name"). A pasted channel URL or bare id is normalized to that
 * form so the entry actually matches at skip time.
 *
 * Writes go through updateWhitelist (read-fresh-serialized) so two open options
 * tabs can't clobber each other, and a chrome.storage.onChanged listener keeps
 * the displayed list current when it changes elsewhere.
 */

import { WHITELIST_KEY } from "../shared/categories.js";
import { observeLocal, updateWhitelist } from "../shared/settingsStore.js";
import { t } from "../shared/i18n.js";
import { saveChange } from "../shared/saveFeedback.js";

// Mirrored in content/channel.js for the classic scripts. See tests/whitelist.test.mjs.
/** Decode one stored ID. Only handles are case-insensitive. */
function channelKey(value) {
  if (typeof value !== "string" || /%2f/i.test(value)) return null;
  let id;
  try {
    id = decodeURIComponent(value).normalize("NFC");
  } catch {
    return null;
  }
  if (/^@[\p{L}\p{N}][\p{L}\p{N}\p{M}._·-]*$/u.test(id) && !/[._·-]$/.test(id)) {
    return id.toLowerCase().normalize("NFC");
  }
  if (/^channel\/UC[A-Za-z0-9_-]+$/.test(id)) return id;
  if (/^(?:c|user)\/[\p{L}\p{N}\p{M}._·-]+$/u.test(id)) return id;
  return null;
}

/** Read the first channel path component, never the query or fragment. */
function channelFromUrl(value) {
  let url;
  try {
    url = new URL(value, "https://www.youtube.com");
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
      !/^(?:www\.|m\.|music\.)?youtube\.com$/.test(url.hostname)) return null;
  const [, first, second] = url.pathname.split("/");
  return channelKey(["channel", "user", "c"].includes(first) ? first + "/" + (second || "") : first);
}

/**
 * Normalize a pasted YouTube channel URL, ID or handle into a storage key.
 * @param {string} raw
 * @returns {string|null} null for unrelated URLs and malformed input.
 */
export function normalizeChannel(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || /[\s\\]/.test(value)) return null;
  if (/^(?:https?:\/\/|\/)/i.test(value)) return channelFromUrl(value);
  if (/^(?:www\.|m\.|music\.)?youtube\.com(?:\/|$)/i.test(value)) {
    return channelFromUrl("https://" + value);
  }
  if (/^UC[A-Za-z0-9_-]{10,}$/.test(value)) return "channel/" + value;
  if (/^(?:@|channel\/|c\/|user\/)/.test(value)) return channelFromUrl("/" + value);
  return channelKey("@" + value);
}

/**
 * Wire the whitelist add/list/remove UI.
 * @param {string} lang
 * @returns {(language: string) => void} update the list labels.
 * @sideEffects Reads/writes chrome.storage.local, renders the whitelist, adds
 *   DOM listeners, and registers storage/language-change listeners.
 */
export function initWhitelist(lang) {
  const listEl = document.getElementById("wl-list");
  const inputEl = document.getElementById("wl-input");
  const addEl = document.getElementById("wl-add");

  let list = [];

  /**
   * Render the current whitelist using the current language.
   * @returns {void}
   * @sideEffects Rebuilds the whitelist DOM and button listeners.
   */
  function render() {
    listEl.textContent = "";
    if (list.length === 0) {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.className = "empty";
      span.textContent = t(lang, "settings_whitelist_empty");
      li.append(span);
      listEl.append(li);
      return;
    }
    for (const ch of list) {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = ch;
      const btn = document.createElement("button");
      btn.className = "secondary";
      btn.textContent = t(lang, "settings_remove");
      btn.setAttribute("aria-label", btn.textContent + " " + ch);
      btn.addEventListener("click", () =>
        saveChange(btn, () => updateWhitelist((items) => items.filter((item) => item !== ch)))
      );
      li.append(span, btn);
      listEl.append(li);
    }
  }

  /**
   * Normalize and add the current input value to the whitelist.
   * @returns {Promise<void>}
   * @sideEffects Clears the input, writes chrome.storage.local when valid, and re-renders.
   */
  async function add() {
    const raw = inputEl.value;
    const ch = normalizeChannel(raw);
    if (!ch) {
      inputEl.setCustomValidity(t(lang, "settings_whitelist_hint"));
      inputEl.reportValidity();
      return;
    }
    inputEl.setCustomValidity("");
    const saved = await saveChange(inputEl, () => updateWhitelist((items) =>
      items.some((item) => channelKey(item) === ch) ? items : [...items, ch]
    ));
    if (saved && inputEl.value === raw) inputEl.value = "";
  }

  addEl.addEventListener("click", add);
  inputEl.addEventListener("input", () => inputEl.setCustomValidity(""));
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && !e.repeat) add();
  });

  observeLocal(WHITELIST_KEY, (value) => {
    list = Array.isArray(value) ? value : [];
    render();
  });

  return (newLang) => {
    lang = newLang;
    if (inputEl.validity?.customError) inputEl.setCustomValidity(t(lang, "settings_whitelist_hint"));
    render();
  };
}
