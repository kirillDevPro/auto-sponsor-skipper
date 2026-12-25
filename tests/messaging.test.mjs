// Headless: reject bad watch URLs before messaging, and bound retries to the
// live navigation. Run: node tests/messaging.test.mjs
import { readFileSync } from "node:fs";
import { watchVideoIdFromUrl } from "../popup/popupStatus.js";
import { registerMessageHandler } from "../background/messageHandler.js";

let fails = 0;
const ok = (condition, name) => {
  if (!condition) fails++;
  console.log(condition ? "[PASS]" : "[FAIL]", name);
};
const script = (name) => readFileSync(new URL("../content/" + name + ".js", import.meta.url), "utf8");
const valid = "Ab_-3456789";

// Use the real classic navigation loop and the module-tree URL parser.
const env = { __SBSKIP__: { videoTarget: { current: () => null } } };
const location = { pathname: "/watch", search: "" };
let check;
const events = { addEventListener() {} };
new Function("self", "location", "window", "document", "setInterval", script("navigation"))(
  env, location, events, events, (fn) => { check = fn; }
);
const nav = env.__SBSKIP__.navigation;
nav.start(() => {});
let listener;
globalThis.chrome = { runtime: { onMessage: { addListener(fn) { listener = fn; } } } };
globalThis.fetch = async () => { throw new Error("unexpected network request"); };
registerMessageHandler();
for (const id of [valid, "5GKIUKsrnKo", "abcdef", "ab cd123456", "ab/cd123456",
  "a".repeat(12), "a".repeat(20000), "https://example.com/", "abc1234567\n"]) {
  const expected = [valid, "5GKIUKsrnKo"].includes(id) ? id : null;
  location.search = "?v=" + encodeURIComponent(id);
  check();
  const popup = watchVideoIdFromUrl("https://www.youtube.com/watch" + location.search);
  ok(nav.currentVideoId() === expected && popup === expected,
     "content and popup agree on " + JSON.stringify(id.slice(0, 15)));
  if (!expected) {
    let response;
    const channel = listener({ type: "GET_SEGMENTS", videoId: id }, {}, (r) => { response = r; });
    ok(channel !== true && response?.error === "bad videoId", "bad input rejected before cache or fetch");
  }
}
ok(watchVideoIdFromUrl("http://www.youtube.com/watch?v=" + valid) === null,
   "popup respects HTTPS content-script scope");

// Fake only the timers and runtime. An accepted send must disarm its timeout.
async function exercise({ expire = false, navigate = false, bad = false, attempts = 4 } = {}) {
  const self = {};
  const ns = {};
  self.__SBSKIP__ = ns;
  const delays = [];
  let current = true, calls = 0;
  const runtime = {
    id: "test",
    sendMessage(msg, done) {
      calls++;
      if (expire) runtime.id = null;
      if (navigate) current = false;
      done(bad ? { ok: false, error: "bad videoId" } : undefined);
    }
  };
  const timers = new Set();
  function schedule(fn, delay) {
    if (delay === 10000) {
      timers.add(fn);
      return fn;
    }
    delays.push(delay);
    fn();
  }
  new Function("self", "chrome", script("config"))(self, { runtime });
  new Function("self", "chrome", "setTimeout", "clearTimeout", script("swClient"))(
    self, { runtime }, schedule, (id) => timers.delete(id)
  );
  const result = await ns.getSegments(valid, { attempts, isCurrent: () => current });
  ok(!result.ok && timers.size === 0, "transport failure clears the attempt timer");
  return { calls, delays };
}
const all = await exercise();
ok(all.calls === 4 && all.delays.join() === "300,600,1200", "backoff occurs only between attempts");
for (const option of [{ expire: true }, { navigate: true }, { bad: true }, { attempts: 1 }]) {
  const result = await exercise(option);
  ok(result.calls === 1 && !result.delays.length, "no retry or delay for " + JSON.stringify(option));
}

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
