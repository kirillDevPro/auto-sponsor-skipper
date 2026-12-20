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
    let key, saved;
    let undone = false;
    // Either signal confirms the same unique key. A tab may see the storage
    // event long before its set() promise resolves, even across many skips.
    function finish(success) {
      if (undone || saved !== undefined) return;
      saved = success;
      if (NS.contextAlive()) chrome.storage.onChanged.removeListener(onWrite);
    }
    function onWrite(changes, area) {
      if (area === "local" && changes[key]?.newValue != null) finish(true);
    }
    try {
      key = NS.STORAGE.STATS_PENDING_PREFIX + crypto.randomUUID();
      chrome.storage.onChanged.addListener(onWrite);
    } catch {
      return ignore;
    }
    // Keep the original instant on Undo, even if a reset has happened since.
    const change = {
      seconds,
      generation: NS.settings.statsGeneration(),
      skippedAt: performance.timeOrigin + performance.now()
    };
    submit(key, change).then(finish);
    return async () => {
      if (undone || saved === false) return;
      undone = true;
      // When both signals are late, ask the worker to verify the credit
      // immediately. Waiting here risks losing Undo if this tab closes.
      if (saved === undefined && NS.contextAlive()) chrome.storage.onChanged.removeListener(onWrite);
      await submit(key + "_undo", { ...change, seconds: -seconds, unconfirmed: !saved });
    };
  };
})();
