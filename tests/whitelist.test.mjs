// Headless: normalizeChannel must produce ids that content/channel.js can
// actually return ("@handle", "channel/UC...", "c/name", "user/name"), else
// null. Run: node tests/whitelist.test.mjs
import { normalizeChannel } from "../settings/whitelist.js";
import { readFileSync } from "node:fs";

let fails = 0;
const eq = (got, want, msg) => {
  if (got !== want) { console.log("[FAIL]", msg, "got", JSON.stringify(got), "want", JSON.stringify(want)); fails++; }
  else console.log("[PASS]", msg);
};

eq(normalizeChannel("@handle"), "@handle", "handle with @");
eq(normalizeChannel("handle"), "@handle", "bare handle gets @");
eq(normalizeChannel("UCabcdefghijklmnopqrstuv"), "channel/UCabcdefghijklmnopqrstuv", "bare UC id -> channel/UC...");
eq(normalizeChannel("channel/UCabcdefghijklmnopqrstuv"), "channel/UCabcdefghijklmnopqrstuv", "channel/UC passthrough");
eq(normalizeChannel("https://www.youtube.com/@somechannel"), "@somechannel", "URL @handle");
eq(normalizeChannel("https://www.youtube.com/channel/UC123456789012345678"), "channel/UC123456789012345678", "URL channel id");
eq(normalizeChannel("c/SomeName"), "c/SomeName", "legacy c/ form");
eq(normalizeChannel("user/SomeUser"), "user/SomeUser", "legacy user/ form");
eq(normalizeChannel(""), null, "empty -> null");
eq(normalizeChannel("   "), null, "whitespace -> null");
eq(normalizeChannel("has spaces!!"), null, "unmatchable -> null (not stored)");
eq(normalizeChannel("@"), null, "lone @ -> null");

const unicode = "@\u0422\u0435\u0441\u0442";
const encoded = "@" + encodeURIComponent(unicode.slice(1));
const canonical = unicode.toLowerCase();
for (const value of [unicode, unicode.slice(1), encoded, "youtube.com/" + encoded,
  "https://www.youtube.com/" + encoded + "/videos?view=1#about", "https://m.youtube.com/" + unicode]) {
  eq(normalizeChannel(value), canonical, "normalize localized handle " + value);
}
eq(normalizeChannel("@Cafe\u0301"), "@caf\u00e9", "canonical composition of combining marks");
eq(normalizeChannel("https://youtube.com/%40Mix_1"), "@mix_1", "encoded @ in a channel URL");
eq(normalizeChannel("https://youtube.com/user/SomeUser/featured"), "user/SomeUser", "legacy channel page with suffix");
eq(normalizeChannel("@SomeName/videos"), "@somename", "relative handle tab");
eq(normalizeChannel("user/SomeUser?foo=bar"), "user/SomeUser", "relative legacy path with query");
eq(normalizeChannel("channel/UCabcdefghijklmnopqrstuv/"), "channel/UCabcdefghijklmnopqrstuv", "relative id with slash");
for (const bad of ["alice@example.com", "@foo bar", "foo @test", "https://notyoutube.com/@test",
  "https://www.youtube.com.evil.example/@test", "https://www.youtube.com/watch?v=abc&who=@test",
  "https://www.youtube.com/watch/@test", "https://example.com/channel/UCabcdefghijklmnopqrstuv",
  "@bad%2Fname", "@bad%2", "@bad%20name", "@@foo", "channel/", "user/", "https://youtube.com/"]) {
  eq(normalizeChannel(bad), null, "reject unrelated text or URL " + bad);
}

// Compare the user input path against the real DOM reader, including legacy
// percent-encoded entries which must work without rewriting the user's list.
let href = "", metaId = null, metaChannel = null, ownerVideo = null, author = null;
const document = {
  querySelector(sel) {
    if (sel.includes('itemprop="videoId"')) return metaId ? { content: metaId } : null;
    if (sel.includes('itemprop="channelId"')) return metaChannel ? { content: metaChannel } : null;
    if (sel.includes('itemprop="identifier"')) return author && { content: author.videoId };
    if (sel.includes('itemprop="author"')) return author && { href: author.href };
    if (sel === "a.ytd-channel-name") return { href: "https://www.youtube.com/@recommendation" };
    const holder = ownerVideo === null ? null : { getAttribute: () => ownerVideo };
    return href ? { href, closest: () => holder } : null;
  }
};
const self = { __SBSKIP__: {} };
new Function("self", "document", readFileSync(new URL("../content/channel.js", import.meta.url), "utf8"))(self, document);
const channel = self.__SBSKIP__.channel;
const combined = "@J\u030cmain";
href = "https://www.youtube.com/" + encodeURIComponent(combined);
const stored = normalizeChannel(combined);
eq(normalizeChannel(stored), stored, "lowercasing keeps a normalized id stable");
eq(channel.isWhitelisted([stored], "id"), true, "stored combining sequence matches the original owner URL");
for (const value of [encoded, "@SomeName", "user/SomeUser", "c/SomeName", "channel/UCabcdefghijklmnopqrstuv"]) {
  href = "https://www.youtube.com/" + value;
  eq(channel.current(), normalizeChannel(value), "editor and owner link agree for " + value);
}
href = "https://www.youtube.com/" + encoded;
eq(channel.isWhitelisted?.([unicode], "id"), true, "typed Unicode matches encoded owner");
eq(channel.isWhitelisted?.([encoded], "id"), true, "older encoded item still matches");
eq(channel.isWhitelisted?.([canonical], "id"), true, "handle matching is case insensitive");
const channelId = "UCabcdefghijklmnopqrstuv";
metaId = "id";
metaChannel = channelId;
eq(channel.isWhitelisted?.(["channel/" + channelId], "id"), true, "same-video metadata matches an id behind a handle");
eq(channel.isWhitelisted?.(["channel/" + channelId.toUpperCase()], "id"), false, "channel ids keep their case");
eq(channel.isWhitelisted?.(["channel/" + channelId], "new"), false, "wrong video's channel metadata is ignored");
href = "";
eq(channel.current(), null, "a recommendation cannot stand in for the owner");
href = "https://notyoutube.com/@foreign";
eq(channel.current(), null, "foreign owner URL fails open");
eq(channel.isPending?.("id"), true, "an unreadable owner is pending");
href = "https://www.youtube.com/@owner";
eq(channel.isPending?.("id"), false, "an owner without a named video is taken as current");
ownerVideo = "id";
eq(channel.isPending?.("id"), false, "an owner shown for this video is current");
ownerVideo = "old";
eq(channel.isPending?.("id"), true, "an owner shown for the previous video is pending");

// The server names the owner in the page microdata, which can be seconds ahead
// of the owner link on a slow page. It describes only the video it identifies.
href = "";
metaId = metaChannel = ownerVideo = null;
author = { videoId: "loaded", href: "http://www.youtube.com/@Owner" };
eq(channel.isWhitelisted(["@owner"], "loaded"), true, "microdata names a whitelisted owner before the link renders");
eq(channel.isWhitelisted(["@other"], "loaded"), false, "microdata does not match another channel");
eq(channel.isPending("loaded"), true, "microdata alone does not end the wait for the owner link");
eq(channel.isWhitelisted(["@owner"], "next"), false, "microdata of the loaded video is ignored after navigation");
eq(channel.isWhitelisted(["@owner"]), false, "microdata needs a known video");

console.log(fails ? "FAILED" : "OK");
process.exit(fails ? 1 : 0);
