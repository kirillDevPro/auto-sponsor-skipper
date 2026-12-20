/**
 * content/skipCounter.js — persist one local change immediately after a seek.
 * The worker may still be starting when this tab closes. A unique storage key
 * hands it the work without a tab timer or an open message port.
 */

;(() => {
  const NS = self.__SBSKIP__;
  const ignore = async () => {};

  /** Persist a signed duration. Never interfere with playback on a storage failure. */
  async function submit(values) {
    if (!NS.contextAlive()) return false;
    try {
      await chrome.storage.local.set(values);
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
    const receipt = NS.STORAGE.STATS_RECEIPT_PREFIX + key;
    // Keep the original instant on Undo, even if a reset has happened since.
    const change = {
      seconds,
      generation: NS.settings.statsGeneration(),
      skippedAt: performance.timeOrigin + performance.now()
    };
    let saved;
    let undone = false;
    // The receipt exists exactly when the original write succeeded. Once the
    // reply arrives the tab can vouch for it, unless Undo already took over.
    submit({ [key]: change, [receipt]: true }).then(async (success) => {
      saved = success;
      if (success && !undone && NS.contextAlive()) {
        try { await chrome.storage.local.remove([receipt]); } catch { /* cleaned on restart */ }
      }
    });
    return async () => {
      if (undone || saved === false) return;
      undone = true;
      // Waiting here risks losing Undo if this tab closes.
      await submit({ [key + "_undo"]: { ...change, seconds: -seconds, unconfirmed: !saved } });
    };
  };
})();
