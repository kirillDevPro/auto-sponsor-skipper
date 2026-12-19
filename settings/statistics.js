/**
 * settings/statistics.js — the Statistics section: total segments skipped and
 * total time saved, with a reset button.
 */

import { resetStats } from "../shared/settingsStore.js";
import { bindStats } from "../shared/statsView.js";
import { saveChange } from "../shared/saveFeedback.js";

/**
 * Bind live statistics and the reset button.
 * @param {string} language
 * @returns {(language: string) => void} update the time units.
 */
export function initStatistics(language) {
  const count = document.getElementById("stat-count");
  const time = document.getElementById("stat-time");
  const reset = document.getElementById("stat-reset");
  reset.addEventListener("click", () => saveChange(reset, resetStats));
  return bindStats(count, time, language);
}
