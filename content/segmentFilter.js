/**
 * content/segmentFilter.js — the single source of truth for "which segments are
 * active" (i.e. would actually be skipped) given the raw API segments, the
 * user's settings, and whether the current channel is whitelisted.
 *
 * Both the skip engine (which seeks past these) and the timeline markers (which
 * draw these) call this ONE function, so the marker set is definitionally equal
 * to the skipped set — they can never drift apart.
 *
 * This is a DELIBERATE duplicate of shared/segmentFilter.js filterActive (the
 * classic content tree can't import the module tree) — the module copy is what the
 * popup's honest status line runs. Keep the two behaviorally identical; their
 * active sets and ordering are pinned by tests/segmentFilter.test.mjs.
 *
 * Pure and load-safe: no `document`, no `chrome`, no DOM. That keeps it
 * headlessly testable and lets it load before any other content module needs it.
 */

;(() => {
  const NS = self.__SBSKIP__;
  const EPS = 0.15; // seconds of tolerance around a boundary

  NS.segmentFilter = {
    EPS,

    /**
     * SponsorBlock often lists one span under two categories with slightly
     * different ends. Seeking to the shorter end first would skip, count and
     * announce the same span twice, and Undo would take back only one of them.
     * The engine and the marker tooltip both ask here, so they name the same segment.
     * @param {Array<{start:number,end:number}>} segments - candidates.
     * @param {{start:number,end:number}} seg - the segment that was reached.
     * @returns {object} the longest candidate that starts together with `seg`.
     */
    longestFrom(segments, seg) {
      return segments.reduce((best, s) =>
        Math.abs(s.start - seg.start) <= EPS && s.end > best.end ? s : best, seg);
    },

    /**
     * Filter raw segments down to the ones that should be acted on.
     * @param {Array<{start:number,end:number,category:string}>} raw
     * @param {{enabled:boolean, categories:Object<string,boolean>, minSegmentLength?:number}} settings
     * @param {boolean} whitelisted - true if the current channel is whitelisted.
     * @returns {Array<{start:number,end:number,category:string}>} active segments,
     *   in the SAME order as `raw` (the order the skip engine and the
     *   marker tooltip scan for the first covering segment).
     */
    filterActive(raw, settings, whitelisted) {
      if (whitelisted || !settings || !settings.enabled) return [];
      const minLen = settings.minSegmentLength || 0;
      const cats = settings.categories || {};
      return (raw || []).filter(
        (seg) => cats[seg.category] === true && seg.end - seg.start >= minLen
      );
    }
  };
})();
