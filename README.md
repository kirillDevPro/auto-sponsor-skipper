<p align="center">
  <img src="assets/hero.png" alt="Auto Sponsor Skipper — automatically skip sponsor segments on YouTube" width="880">
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/auto-sponsor-skipper/nlneheilnhkcgepoepjjlcfedngaapce"><img src="https://img.shields.io/chrome-web-store/v/nlneheilnhkcgepoepjjlcfedngaapce?label=Chrome%20Web%20Store&color=4285F4&logo=googlechrome&logoColor=white" alt="Chrome Web Store"></a>
  <a href="https://chromewebstore.google.com/detail/auto-sponsor-skipper/nlneheilnhkcgepoepjjlcfedngaapce"><img src="https://img.shields.io/chrome-web-store/users/nlneheilnhkcgepoepjjlcfedngaapce?label=users&color=34A853&logo=googlechrome&logoColor=white" alt="Chrome Web Store users"></a>
  <a href="https://github.com/kirillDevPro/auto-sponsor-skipper/actions/workflows/ci.yml"><img src="https://github.com/kirillDevPro/auto-sponsor-skipper/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="#status"><img src="https://img.shields.io/badge/verified%20working-2026--12--18-16A34A" alt="Verified working: 2026-12-18"></a>
  <img src="https://img.shields.io/badge/Manifest-V3-4285F4" alt="Manifest V3">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-source--available%20%C2%B7%20personal%20use-2563EB" alt="License: source-available, personal use only"></a>
  <img src="https://img.shields.io/badge/tracking-none-16A34A" alt="No tracking">
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#permissions--data">Permissions &amp; data</a> ·
  <a href="#install">Install</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#license">License</a>
</p>

Auto Sponsor Skipper is a Chrome (Manifest V3) extension that fast-forwards the YouTube HTML5 player past the parts of a video you didn't come to watch — sponsor reads, self-promotion, and "like &amp; subscribe" reminders — using crowd-sourced timestamps from the [SponsorBlock](https://sponsor.ajay.app) community database. It runs only on YouTube watch pages, sends no personal data anywhere, and does no tracking.

## Status
Maintained and working as of the last check. A live check runs every week: the extension is loaded into a clean browser, opens a YouTube video that has SponsorBlock segments and confirms the player skips past a sponsor segment. Rare commits mean the extension is stable, not abandoned.

Verified working: 2026-12-18

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/auto-sponsor-skipper/nlneheilnhkcgepoepjjlcfedngaapce).

## Features
- **Automatic skipping** — no button to press; segments are skipped as you watch.
- **Choose what to skip** — sponsor, self-promotion, and reminders are on by default. Intro, outro, preview/recap, filler, non-music sections, and hook/greeting are optional.
- **Timeline markers and Undo** — hover over a marker to see the category and length. Focus or hover over the skip notice to keep it open while you decide whether to undo the skip.
- **Current video status** — open the popup to see how many segments match your settings. When the popup finds new segments, the player picks them up without a reload.
- **Minimum segment length** — ignore very short segments if you prefer.
- **Per-channel whitelist** — enter a [YouTube handle](https://support.google.com/youtube/answer/11585688?hl=en) or paste the channel link. Use the handle if the watch page does not expose a matching channel ID.
- **Live statistics** — see the skip count and time saved in the popup and the Statistics tab. Use the arrow keys to move between the Settings and Statistics tabs.
- **Privacy-first, minimal permissions** — one narrow network host, no `tabs`, no analytics, no accounts.

## How it works
The extension is split so that skipping keeps working even when Chrome suspends the background service worker:

- A **stateless service worker** looks up skip segments. To find them it sends only the **first 4 hexadecimal characters of a SHA-256 hash of the video ID** to `https://sponsor.ajay.app` and receives candidate segments back as JSON. The full video ID never leaves your browser — the 4-character prefix is *k-anonymous* (it matches thousands of videos), so SponsorBlock cannot tell which video you are watching.
- A **content script** on the YouTube page does the actual skipping: it watches the player's current time and seeks past enabled segments. All durable state (settings, cache, statistics, whitelist) lives in `chrome.storage`, so a suspended-then-woken worker can never break skipping.
- Each skip goes straight into local storage under a temporary key. The worker combines changes from all tabs and removes processed entries. To verify an Undo that arrives before the tab gets a write confirmation, the worker keeps up to 64 random keys locally. They contain no video or channel information. Reset clears these keys and starts a fresh count. You can still undo an earlier skip to watch that segment without affecting the new totals.

No remote code is loaded or executed — the service worker fetches JSON **data** only.

## Permissions &amp; data
| Permission | Why it's needed |
|---|---|
| `storage` | Save your settings, a per-video segment cache, and the skip counter locally. |
| host `https://sponsor.ajay.app/*` | Fetch community skip segments for the current video. This is the **only** network host. |
| content script on `https://www.youtube.com/*` | Read the player's current time to seek past segments; read the channel id for the optional whitelist. |
| `activeTab` | When you open the popup, read the active tab's URL once to show that YouTube video's segment status. No script injection, no standing host access. Chrome grants this temporary access on invocation and revokes it on tab navigation or close; the code only reads the URL at popup startup. |

Not requested: `tabs`, `history`, `alarms`, `scripting`, `unlimitedStorage`, or any broad host permission.

## Install
### From the Chrome Web Store (recommended)
1. Open the listing: **[Auto Sponsor Skipper on the Chrome Web Store](https://chromewebstore.google.com/detail/auto-sponsor-skipper/nlneheilnhkcgepoepjjlcfedngaapce)**.
2. Click **Add to Chrome**, then **Add extension** to confirm.
3. Open any YouTube watch page — skipping starts automatically. Use the toolbar icon to toggle categories or the options page for the whitelist and stats.

### From source (for development)
1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode** (top-right).
4. Click **Load unpacked** and select the repository folder.

## Building the store zip
There is no build step. The upload package is produced straight from a committed tree with `git archive`, which honors the `export-ignore` rules in `.gitattributes` so development files never ship:

```bash
version=$(git show HEAD:manifest.json | node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).version")
git archive --format=zip -o "auto-sponsor-skipper-$version.zip" HEAD
```

The resulting zip contains only the shippable set: `manifest.json`, `background/`, `content/`, `popup/`, `settings/`, `shared/`, `_locales/`, `icons/`, and `LICENSE`.

## Development
There are no dependencies. Every `.js` / `.mjs` file is syntax-checked with `node --check`, and the headless tests run on plain Node (20+):

```bash
node --check background/background.js          # any file
for f in tests/*.test.mjs; do node "$f"; done  # hash, api, cache, integration, whitelist
```

CI runs the same checks on every push and pull request.

## Privacy
The extension keeps no servers, runs no analytics, and tracks nothing. Only a 4-character hashed prefix of the video ID is ever sent off-device (to SponsorBlock). Full details are in the **[Privacy Policy](https://kirilldevpro.github.io/auto-sponsor-skipper/)**.

## Attribution
Segment data by **SponsorBlock** (https://sponsor.ajay.app), licensed **CC BY-NC-SA 4.0**.

This is a free, non-commercial, read-only client and is **not affiliated with, endorsed by, or created by SponsorBlock or YouTube / Google**.

## Contributing
Issues and pull requests are welcome. Section 4 of the [LICENSE](LICENSE) lets you fork and modify the code for the purpose of preparing a contribution, and sets out the licence you grant the author over what you submit. Please keep changes minimal-permission, and run `node --check` plus the tests before opening a pull request.

## License
Source-available under a [proprietary license](LICENSE), © 2026 kirillDevPro. You may **view the source** and run the extension for your **own personal, non-commercial use**. You may **not** redistribute it, publish it (or any modified or rebranded version) to the Chrome Web Store or any other store or platform, or use it commercially. Carve-outs apply for the rights GitHub's own terms grant over public content — both to other users of that platform (viewing and forking within GitHub) and to GitHub itself — for forking or modifying the code to prepare a contribution back to this repository, and for anything applicable law does not permit to be waived. See [LICENSE](LICENSE) for the full terms, the warranty disclaimer, and the limitation of liability. This is **not** open-source software.
