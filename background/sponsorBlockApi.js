/**
 * background/sponsorBlockApi.js — builds and performs the SponsorBlock GET
 * request against the privacy hash-prefix endpoint, then normalizes the
 * response down to the minimal { start, end, category } segment shape.
 *
 * The query-array parameters (categories) MUST be URL-encoded; raw brackets and
 * quotes break the request. URLSearchParams handles the encoding for us.
 * The endpoint returns an array of videos sharing the hash prefix, so we filter
 * to the exact videoID. The per-video object exposes { videoID, segments } —
 * the `hash` field is not guaranteed present, so we key only on videoID.
 */

import {
  API_BASE,
  SERVICE,
  ACTION_TYPE,
  HASH_PREFIX_LEN,
  API_TIMEOUT_MS
} from "./constants.js";
import { CATEGORY_IDS } from "../shared/categories.js";
import { isSkipSegment } from "../shared/videoCache.js";
import { sha256HexPrefix } from "./hash.js";

/**
 * @typedef {{ start: number, end: number, category: string }} Segment
 * @typedef {{ status: "found"|"empty", segments: Segment[] }} SegmentResult
 */

/** A missing or blank field cannot identify a video, category or action. */
function hasText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Fetch skip segments for one video from SponsorBlock.
 * @param {string} videoId - the 11-char YouTube videoID.
 * @param {typeof fetch} [fetchImpl] - injectable fetch (for headless tests).
 * @returns {Promise<SegmentResult>} normalized result; "empty" for 404 / no match.
 * @throws on network failure, malformed data or non-404 HTTP error.
 */
export async function fetchSegments(videoId, fetchImpl = fetch) {
  const prefix = await sha256HexPrefix(videoId, HASH_PREFIX_LEN);

  const params = new URLSearchParams();
  params.set("service", SERVICE);
  params.set("categories", JSON.stringify(CATEGORY_IDS));
  params.set("actionType", ACTION_TYPE);

  const url = `${API_BASE}/${prefix}?${params.toString()}`;

  // Bound the request: a hung TCP connection must not leave the message channel
  // (and the content script's retry loop) waiting forever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  let videos;
  try {
    const res = await fetchImpl(url, { method: "GET", signal: controller.signal });
    if (res.status === 404) return { status: "empty", segments: [] };
    if (!res.ok) throw new Error(`SponsorBlock HTTP ${res.status}`);
    // fetch resolves on headers. Keep the deadline until the body arrives.
    videos = await res.json();
  } finally {
    clearTimeout(timer);
  }

  if (!Array.isArray(videos)) throw new Error("Invalid SponsorBlock response");
  const mine = videos.find((v) => v?.videoID === videoId);
  if (!mine) {
    if (videos.length && !videos.some((v) => hasText(v?.videoID))) {
      throw new Error("Missing SponsorBlock video IDs");
    }
    return { status: "empty", segments: [] };
  }
  if (!Array.isArray(mine.segments)) throw new Error("Invalid SponsorBlock segments");

  const segments = [];
  let malformed = false;
  for (const row of mine.segments) {
    // Older responses omit actionType when the query already specifies it.
    const action = row?.actionType === undefined ? ACTION_TYPE : row.actionType;
    if (!hasText(row?.category) || !hasText(action)) {
      malformed = true;
      continue;
    }
    // Unsupported actions and categories are valid data outside our scope.
    if (action !== ACTION_TYPE || !CATEGORY_IDS.includes(row.category)) continue;
    const pair = row.segment;
    const segment = Array.isArray(pair) && pair.length === 2
      ? { start: pair[0], end: pair[1], category: row.category }
      : null;
    if (isSkipSegment(segment)) segments.push(segment);
    else malformed = true;
  }
  // Keep valid siblings. With none left, let the caller retry a corrupt response.
  if (!segments.length && malformed) throw new Error("Invalid SponsorBlock segment data");
  segments.sort((a, b) => a.start - b.start);
  return segments.length
    ? { status: "found", segments }
    : { status: "empty", segments: [] };
}
