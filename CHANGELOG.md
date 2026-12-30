# Changelog

All notable changes to Auto Sponsor Skipper are documented here. This project follows [semantic versioning](https://semver.org/).

## 1.7.5
- When you seek back into a skipped segment, it now plays through even if a segment of another category lies inside it.
- A part of the video that is listed under two categories is now skipped in one jump and counted once. Undo takes all of it back.

## 1.7.4
- Undo now lets the whole segment play. A segment of another category inside it no longer makes the video jump ahead again.

## 1.7.3
- Moving to another video no longer makes the old one jump ahead, and the new video's sponsor segment is skipped even on a slow connection.
- A whitelisted channel's opening sponsor segment is no longer skipped when the page is slow to show the channel name.

## 1.7.2
- A whitelisted channel's opening sponsor segment is no longer skipped when you click through to its video from another channel's video.

## 1.7.1
- A whitelisted channel's opening sponsor segment is no longer skipped when you open its video in a new tab or reload the page.

## 1.7.0
- Opening the popup can now update skips and timeline markers on a video you already have open. Your Undo choice survives these updates.
- Skipping follows the main player when YouTube replaces it. Markers adjust when the duration changes, and hover labels recover when the controls are rebuilt.
- The channel whitelist recognizes international handles and encoded YouTube links. Changes apply immediately to the current video.
- Both statistics views update while open. Quick edits in the popup and Settings are saved in order, and a failed save shows a message in your language.
- Skips count even when two tabs skip at once or you close a tab right away. Resetting statistics also clears pending skips. Undo still takes you back to the segment, and an older Undo leaves your new totals alone.
- The skip notice and timeline markers stay out of the way while YouTube plays its own ads. Hover labels fit inside the timeline and leave room for the preview timestamp.
- The browser tab now shows the Settings title in your chosen language and updates when you switch languages.
- Settings fit narrow windows, and you can scroll to the settings button in a short popup. Use the arrow keys to switch tabs and keep the skip notice open by focusing Undo.
- Concurrent lookups share cache work. Slow or damaged responses can be retried, and a failed cache write no longer discards usable segments.

## 1.6.0
- 27 interface languages, up from 3: العربية, Български, Čeština, Dansk, Deutsch, Ελληνικά, English, Español, Eesti, فارسی, Suomi, Français, हिन्दी, Italiano, 日本語, 한국어, Lietuvių, Norsk, Polski, Português, Română, Русский, Slovenčina, Svenska, Türkçe, Українська, 中文 (简体).
- New installs now start in your browser's language instead of English, when it is one of the 27. Your own choice in Settings always wins and is never overwritten — and if you had never picked a language, you get your own one on this update.
- The extension's name and description in `chrome://extensions` and the Chrome Web Store are now shown in your language too.

## 1.5.0
- The popup now tells you what will actually be skipped on the video you're watching — "Will skip: 3" — or, when nothing will be, exactly why: skipping is off, the channel is whitelisted, those segment categories are turned off, the segments are shorter than your minimum length, none are marked yet, or the data failed to load.
- The skip notice now shows how long the skipped segment was (e.g. "Skipped: Sponsor · 1:04"), stays on screen while your pointer is over it so it can't vanish as you reach for **Undo**, and announces each skip to screen readers.
- Each category now has a colored dot in the popup and Settings, matching its marker color on the progress bar.
- New "Hook / greeting" category (the spoken intro/greeting at the start of some videos) — available to turn on, off by default.

## 1.4.0
- A brief skip notice now appears over the player each time a segment is skipped, showing which category was skipped and an **Undo** button that jumps you back to the start of the segment (and corrects the stats). It also has a close button and fades away on its own after a few seconds.
- New Settings toggle "Show a skip notice with an undo button" (on by default) to turn the notice off.

## 1.3.0
- The popup now shows the current video's SponsorBlock status — how many segments the community has marked, "no segments marked yet", or a load error — for the YouTube tab you're viewing, and re-checks the moment you open it.
- Freshly submitted segments are picked up much sooner: a video with no segments is re-checked about 90 seconds after it was last looked up (previously 12 hours).
- No more "Extension context invalidated" console errors after the extension updates while a YouTube tab is open: the orphaned tab now degrades quietly and resumes on its next navigation or reload (skipping was never affected).

## 1.2.0
- Three interface languages — English, Українська, Русский — chosen from a menu in Settings (default English, independent of the browser language) and applied instantly across the popup, the options page, and the timeline tooltip.
- The popup now shows total time saved next to the segments-skipped counter, as two tiles.
- The options page is organized into Settings and Statistics tabs.
- Minimum segment length now defaults to 3 seconds.

## 1.1.0
- Colored skip-segment markers on the YouTube progress bar, with a hover tooltip showing the category and length.
- Option to show or hide the timeline markers.

## 1.0.0
Initial public release.

- Automatic skipping of SponsorBlock segments on YouTube watch pages.
- Categories: sponsor, self-promotion, and reminders enabled by default; intro, outro, preview/recap, filler, and non-music available as optional toggles.
- Minimum-segment-length filter.
- Per-channel whitelist.
- Skip counter (segments skipped and time saved).
- Stateless Manifest V3 service worker with a per-video segment cache; k-anonymous 4-character hash lookup against the SponsorBlock API.
- Dark Material Design 3 popup and options UI. English locale.
