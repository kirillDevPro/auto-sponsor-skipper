/**
 * content/skipCounter.js — persist one local change immediately after a seek.
 * The worker may still be starting when this tab closes. A unique storage key
 * hands it the work without a tab timer or an open message port.
 */

;(() => {
  const NS = self.__SBSKIP__;
  const ignore = async () => {};

  /** Persist a signed duration. Never interfere with playback on a storage failure. */
  async function submit(key, change) {
    if (!NS.contextAlive()) return false;
    try {
      await chrome.storage.local.set({ [key]: change });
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
    if (!Number.isFinite(seconds) || seconds <= 0 || !NS.contextAlive()) return ignore;
    let key;
    try {
      key = NS.STORAGE.STATS_PENDING_PREFIX + crypto.randomUUID();
    } catch {
      return ignore;
    }
    // Keep the original instant on Undo, even if a reset has happened since.
    const change = {
      seconds,
      generation: NS.settings.statsGeneration(),
      skippedAt: performance.timeOrigin + performance.now()
    };
    let saved;
    submit(key, change).then((success) => { saved = success; });
    let undone = false;
    return async () => {
      if (undone || saved === false) return;
      undone = true;
      // Do not wait for the tab's original write callback. If it is late,
      // the worker must verify this credit before subtracting it.
      await submit(key + "_undo", { ...change, seconds: -seconds, unconfirmed: !saved });
    };
  };
})();
