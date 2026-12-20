/**
 * background/background.js — service-worker entry point.
 *
 * Register listeners synchronously at top level on every cold start, including
 * recovery of interrupted statistics writes. The worker holds
 * no load-bearing in-memory state — all durable state lives in chrome.storage
 * and in the content script — so MV3 suspending and waking this worker can
 * never break segment skipping.
 */

import { registerMessageHandler } from "./messageHandler.js";
import { registerFirstRunLanguage } from "./firstRunLanguage.js";
import { registerSkipStats } from "./skipStats.js";

registerMessageHandler();
registerFirstRunLanguage();
registerSkipStats();
