<p align="center">
  <img src="assets/banner.png" alt="Twitch Adblock" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-3b5bf6"></a>
  <img alt="Manifest V3" src="https://img.shields.io/badge/manifest-v3-22d3a6">
  <img alt="Chromium and Firefox" src="https://img.shields.io/badge/browsers-Chromium%20%7C%20Firefox%20140%2B-0b1020">
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/twitch-adblock/jddamdboodkcdohnjipaidbfcfjgpjho"><img alt="Get it for Chrome" src="https://img.shields.io/badge/Chrome%20Web%20Store-install-3b5bf6?style=for-the-badge&logo=googlechrome&logoColor=white"></a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/twitch-adblock/"><img alt="Get it for Firefox" src="https://img.shields.io/badge/Firefox%20Add--ons-install-ff7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white"></a>
  <a href="https://pay.muleyo.dev/?donation=true"><img alt="Donate" src="https://img.shields.io/badge/Donate-support%20the%20project-22d3a6?style=for-the-badge"></a>
</p>

<p align="center">
  <a href="https://muleyo.github.io/VideoAdBlockForTwitch/">Website</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#install-the-extension">Install</a> ·
  <a href="#turbo-server-optional">Turbo server</a> ·
  <a href="#privacy-and-security">Privacy</a> ·
  <a href="#troubleshooting">Troubleshooting</a>
</p>

Twitch Adblock plays Twitch streams without ad breaks. It does not try to block ads inside the page. It runs in the page next to Twitch's player: when a playlist has an ad in it, the extension swaps the break for the same broadcast from another Twitch session that has no ad, in full quality where there is one. The video itself still comes straight from Twitch, and no server is needed.

One extra session, opened some seconds after the stream starts, waits for the break and usually stays without ads until it is over. You stay live and in full quality, signed in or not; on 1440p streams the break itself plays in 1080p. If that one gets the ad, the extension tries other kinds and takes the best one that is clean.

<p align="center">
  <img src="assets/popup.png" alt="The extension popup: active, paused and server unreachable" width="100%">
</p>

## How it works

```mermaid
sequenceDiagram
    participant P as Twitch player
    participant E as Extension (in the page)
    participant T as Twitch
    P->>T: playlist request
    T-->>E: playlist (with an ad, during a break)
    E->>T: during a break: ask for other sessions of the same stream
    T-->>E: playlists, the best one without the ad is used
    E-->>P: playlist with the break replaced
    P->>T: download video segments directly
```

- Twitch's player fetches its playlists in a web worker. The extension adds a few lines to that worker, so it can look at each playlist before the player does. Playlists without an ad pass through untouched.
- When a playlist has an ad, the extension asks Twitch for other sessions of the same stream, the way its Android and PlayStation apps or an embedded player would, and puts their segments in place of the ad. If you are signed in, your sign-in goes to Twitch's own API for some of them, and nowhere else. Twitch numbers the segments of a broadcast, so the extension knows which ones your player already has: nothing is played twice, nothing is skipped.
- Should every session have the ad for a moment, the recording Twitch makes of the running broadcast takes its place. On a channel without one, the player goes back up to 20 seconds in what was live and carries on from there. Afterwards it moves on to the live edge.
- Twitch counts how many sessions are opened from one internet address. After about 250 it starts every new one with an ad, for an hour or more. The extension opens as few as it can, and mostly kinds that are not counted. If your address is over that and the channel has no public recording, the player goes back those 20 seconds, then shows a still picture of the stream, muted, while the rest of the ad runs.
- Some streamers keep viewers they banned from watching. Twitch decides that by your sign-in, so the extension asks for the stream signed out and it plays anyway, without ads and in up to 1080p. The ban itself stays: you still can't chat.
- The extension talks to Twitch only. There is no server in between, and no account other than yours.
- If Twitch already serves you without ads (Turbo, or a subscription to a channel that gives subscribers an ad-free stream), there is nothing to swap and the extension does nothing.
- The extension's static rules also block a few ad and tracker domains.
- A [Turbo server](#turbo-server-optional) is an optional extra for people who share a Turbo account.

## Quick start

1. **Install the extension** from the [Chrome Web Store](https://chromewebstore.google.com/detail/twitch-adblock/jddamdboodkcdohnjipaidbfcfjgpjho) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/twitch-adblock/).
2. **Reload your Twitch tabs.** There is nothing to set up.
3. Check the popup. The status card says Active.

## Install the extension

**From the stores (recommended)**

- [Chrome Web Store](https://chromewebstore.google.com/detail/twitch-adblock/jddamdboodkcdohnjipaidbfcfjgpjho) for Chrome, Edge, Brave and other Chromium browsers
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/twitch-adblock/) for Firefox 140 or newer

**Manual install**

Download the zip for your browser from the [latest release](https://github.com/muleyo/VideoAdBlockForTwitch/releases/latest) and unzip it, or load the `chrome` / `firefox` folder of this repository directly.

*Chromium browsers (Chrome, Edge, Brave, Helium and others)*

1. Download or clone this repository.
2. Open `chrome://extensions` (or your browser's equivalent) and switch on Developer mode.
3. Click Load unpacked and select the `chrome` folder.

*Firefox 140 or newer*

1. Open `about:debugging#/runtime/this-firefox`.
2. Click Load Temporary Add-on and select `firefox/manifest.json`.
3. Temporary add-ons are removed when Firefox restarts. For a permanent install use the store listing or the signed `.xpi` from the latest release (the `.xpi` is a separate, unlisted add-on, so it does not update to or from the store version).

Turn other Twitch ad blockers off while you use this one, they get in each other's way.

## Turbo server (optional)

Nothing about the ad swap needs a server. The extension can also use a small playlist server that shares one Twitch account with Turbo: it fetches playlists as that account, so they come without ads, in full quality. You only need this if you run, or were given, such a server. Enter its address in the popup under Turbo server. If it is unreachable or stops serving ad-free streams, the extension steps aside and swaps ads in your browser as usual.

To run one you need a Twitch account with Turbo, Docker or Node 18+, and an https address, for example a Cloudflare tunnel.

```sh
cp .env.example .env     # fill in TWITCH_AUTH_TOKEN, TUNNEL_TOKEN and PUBLIC_URL
docker compose --profile named up -d --build
```

Setup steps, all settings, endpoints and troubleshooting are in the **[server documentation](server/README.md)**. Using one Twitch account for several people may go against Twitch's terms, and Twitch can flag the account.

## Privacy and security

- With no server set, the extension only talks to Twitch. It reads the sign-in cookie of twitch.tv the way Twitch's own page does, and uses it to ask Twitch's API for the sessions it swaps in. It never sends it anywhere else. See [PRIVACY.md](PRIVACY.md).
- If you enter a Turbo server, the extension sends it the channel name you open, and your IP address. It sends no login, cookies or page content.
- The extension counts ads locally: the page tells it how many breaks were swapped, and the totals stay in your browser's extension storage. They are never sent anywhere, and the popup can reset them.
- A Turbo server writes no logs and keeps everything in memory. More in the [server documentation](server/README.md#security-and-privacy).
- **Support streamers** (off by default) opens a small muted second Twitch player in a corner of the page. It runs in your own Twitch session, so Twitch serves and counts the ads exactly as it would for any viewer, and your main player stays ad-free. While it is on, that player's requests are neither redirected nor blocked, so Twitch's ad and tracking requests from it go through. It also plays the stream a second time (at the lowest quality), so it uses some bandwidth and the streamer sees one extra viewer. Whether a small muted player counts as a valid ad view is up to Twitch and the advertisers.

## Troubleshooting

| Problem | Likely cause |
| --- | --- |
| Ads still show | Another extension is interfering (turn other Twitch ad blockers off), the popup says Paused, the tab was open before the extension was installed or updated (reload it), or Twitch changed how it serves ads. |
| A still picture with "Blocking ads..." for about half a minute when a channel is opened | Too many streams were opened from your internet address, so Twitch starts all of them with an ad. Turn other Twitch ad blockers off, they open sessions too. It passes by itself; a new address (often a router restart) helps at once. |
| The stream repeats the last seconds when a break starts | For a moment every live session had the ad, so the recording of the broadcast took over. It runs some seconds behind; after the break the player goes back to live. |
| Ads still show in Firefox | In `about:addons`, open Twitch Adblock, then Permissions, and allow access to the `twitch.tv` sites. Also check that the add-on may run in private windows if you use one, then reload the Twitch tab. |
| "Blocking ads..." shows but the picture freezes | Pause and play again, and tell us the channel and time on Discord or in an issue. To see what the extension does, run `localStorage.setItem('ttv-adblock-debug', '1')` in the console of a Twitch tab and reload. |
| The popup says "Turbo server unreachable" | Only if you set a Turbo server: it is not running or the address is wrong. Open `<address>/health`, it should say `ok`. Ads are swapped in your browser meanwhile. |

Problems with a server you run yourself are covered in its [troubleshooting section](server/README.md#troubleshooting).

## Development

```
chrome/    Chromium extension (Manifest V3)
firefox/   Firefox extension (Manifest V3, Firefox 140+)
server/    Optional Turbo sharing server, Dockerfile, tests and its documentation
tests/     Tests of the ad swap (node --test --test-force-exit tests/*.test.mjs)
assets/    Logo and README images
```

The ad swap lives in `chrome/swaplib.js` (playlist rewrite), `chrome/worker.js` (the hook inside Twitch's player worker) and `chrome/inject.js` (puts the hook into the worker); the rest is a content script, the popup and the optional redirect to a Turbo server. `chrome/` and `firefox/` share the same code, only the manifests differ.

Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

Releases are built by a GitHub Actions workflow when a version tag such as `v6.0.3` is pushed. The version in the manifests is set from the tag, so the manifests in the repository carry the placeholder `0.0.0`.

## Support the project

Twitch Adblock is free and open source. If it is useful to you, you can chip in:

[**Donate**](https://pay.muleyo.dev/?donation=true)

Questions and help: [Discord](https://discord.gg/cmH7WYUxkq), or [open an issue](https://github.com/muleyo/VideoAdBlockForTwitch/issues).

## License

[GPL-3.0](LICENSE)
