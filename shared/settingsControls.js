/**
 * shared/settingsControls.js — checkbox binding for the popup and options.
 * The two pages share category rows and use different sets of general toggles.
 */

import { CATEGORIES } from "./categories.js";
import { t } from "./i18n.js";
import { updateSettings } from "./settingsStore.js";
import { saveChange } from "./saveFeedback.js";

/**
 * Build category controls and bind each checkbox once. The returned function
 * syncs values in place, preserving keyboard focus and pending user edits.
 * @param {HTMLElement} container
 * @param {string} language
 * @param {Record<string, HTMLInputElement>} toggles - settings field to control.
 * @returns {(settings: object) => void}
 */
export function initCheckboxes(container, language, toggles) {
  const controls = [];
  function bind(input, key, category = false) {
    const owner = (settings) => category ? settings.categories : settings;
    let pending = 0;
    let revision = 0;
    let confirmed;
    controls.push((settings) => {
      revision++;
      confirmed = owner(settings)[key] === true;
      if (!pending) input.checked = confirmed;
    });
    input.addEventListener("change", async () => {
      // Another page can write and repaint this input before we get the lock.
      const checked = input.checked;
      pending++;
      let atWrite;
      const saved = await saveChange(input, () => updateSettings((settings) => {
        atWrite = revision;
        owner(settings)[key] = checked;
      }));
      // onChanged can precede the write acknowledgement, including a newer
      // value sent by another page. Only fill the gap if no event arrived.
      if (saved && revision === atWrite) confirmed = checked;
      if (--pending === 0) input.checked = confirmed;
    });
  }

  for (const [field, input] of Object.entries(toggles)) bind(input, field);
  container.textContent = "";
  for (const cat of CATEGORIES) {
    const row = document.createElement("div");
    row.className = "cat";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = "cat-" + cat.id;
    bind(input, cat.id, true);

    const dot = document.createElement("span");
    dot.className = "cat-dot";
    dot.style.backgroundColor = cat.color;
    const label = document.createElement("label");
    label.htmlFor = input.id;
    label.dataset.i18n = cat.i18nKey;
    label.textContent = t(language, cat.i18nKey);
    row.append(input, dot, label);
    container.append(row);
  }

  return (settings) => {
    for (const sync of controls) sync(settings);
  };
}
