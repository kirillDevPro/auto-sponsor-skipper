/**
 * content/skipCounter.js — persist one local change immediately after a seek.
 * The worker may still be starting when this tab closes. A unique storage key
 * hands it the work without a tab timer or an open message port.
 */

;(() => {
  const NS = self.__SBSKIP__;

  /** Persist a signed duration. Never interfere with playback on a storage failure. */
  async function submit(seconds, generation) {
    if (!NS.contextAlive()) return false;
    try {
      const key = NS.STORAGE.STATS_PENDING_PREFIX + crypto.randomUUID();
      await chrome.storage.local.set({ [key]: { seconds, generation } });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * @param {number} seconds - skipped duration.
   * @returns {() => Promise<void>} One reversal tied to this skip's reset boundary.
   */
  NS.recordSkip = function (seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return async () => {};
    const generation = NS.settings.statsGeneration();
    const saved = submit(seconds, generation);
    let undone = false;
    return async () => {
      if (undone) return;
      undone = true;
      if (await saved) await submit(-seconds, generation);
    };
  };
})();
