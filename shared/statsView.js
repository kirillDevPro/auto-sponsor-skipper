/**
 * shared/statsView.js — live skip totals for the popup and options page.
 */

import { STATS_KEY } from "./categories.js";
import { observeLocal } from "./settingsStore.js";
import { formatDuration } from "./i18n.js";

/**
 * Bind two text nodes to the counters. Reformat the last value on a language
 * switch without needing another storage read.
 * @param {HTMLElement} count
 * @param {HTMLElement} time
 * @param {string} language
 * @returns {(language: string) => void}
 */
export function bindStats(count, time, language) {
  let seconds = 0;
  observeLocal(STATS_KEY, (stats) => {
    seconds = stats?.seconds || 0;
    count.textContent = String(stats?.count || 0);
    time.textContent = formatDuration(seconds, language);
  });
  return (next) => {
    language = next;
    time.textContent = formatDuration(seconds, language);
  };
}
