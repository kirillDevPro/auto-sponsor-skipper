// Headless: independent module instances simulate two open extension pages.
// Run: node tests/concurrentSettings.test.mjs
import { DEFAULT_SETTINGS } from "../shared/categories.js";

let fails = 0;
const ok = (condition, name) => {
  if (!condition) fails++;
  console.log(condition ? "[PASS]" : "[FAIL]", name);
};
const stored = { settings: { enabled: true }, channelWhitelist: [] };
let fail = false;
const area = {
  async get(key) { return structuredClone({ [key]: stored[key] }); },
  async set(obj) {
    if (fail) { fail = false; throw new Error("quota"); }
    Object.assign(stored, structuredClone(obj));
  }
};
globalThis.chrome = { storage: { local: area, sync: area } };
const popup = await import("../shared/settingsStore.js?popup");
const options = await import("../shared/settingsStore.js?options");

// Deterministic stand-in for the shared, origin-scoped lock manager.
const locks = new Map();
const requests = [];
if (!globalThis.navigator) globalThis.navigator = {};
Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value: {
  request(key, operation) {
    requests.push(key);
    const run = (locks.get(key) || Promise.resolve()).then(operation);
    locks.set(key, run.catch(() => {}));
    return run;
  }
} });
await Promise.all([
  popup.updateSettings((s) => { s.enabled = false; }),
  options.chooseLanguage("pl"),
  options.updateSettings((s) => { s.categories.intro = true; }),
  popup.updateWhitelist((list) => [...list, "@first"]),
  options.updateWhitelist((list) => [...list, "@second"])
]);
ok(!stored.settings.enabled && stored.settings.language === "pl" && stored.settings.categories.intro,
   "concurrent toggle, language and category edits all survive");
ok(stored.channelWhitelist.join() === "@first,@second", "two pages can add different channels");
ok(requests.length === 5 && locks.size === 2, "independent settings and whitelist queues cover both pages");

for (const mode of ["shared", "fallback"]) {
  if (mode === "fallback") delete navigator.locks;
  fail = true;
  const results = await Promise.allSettled([
    popup.updateSettings((s) => { s.enabled = true; }),
    popup.updateSettings((s) => { s.minSegmentLength = 90; }),
    popup.updateSettings((s) => { s.showSkipNotice = false; })
  ]);
  ok(results.map((r) => r.status).join() === "rejected,fulfilled,fulfilled", mode + ": queue recovers after failure");
  ok(stored.settings.minSegmentLength === 90 && !stored.settings.showSkipNotice && !stored.settings.enabled,
     mode + ": each mutation starts from the latest successful write");
  stored.settings = { ...DEFAULT_SETTINGS, enabled: false };
}
console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
