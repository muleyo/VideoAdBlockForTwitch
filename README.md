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
  <a href="#run-your-own-server">Server</a> ·
  <a href="#privacy-and-security">Privacy</a> ·
  <a href="#troubleshooting">Troubleshooting</a>
</p>

Twitch Adblock plays Twitch streams without ad breaks. It does not try to block ads inside the page. The extension sends the player's playlist request to a small server, and when a playlist has an ad in it, the server swaps the break for the same broadcast's ad-free 360p feed (the stream Twitch serves for picture-by-picture). The video itself still comes straight from Twitch.

In our tests, Twitch now puts the same ad on every backup stream during a break. Blockers that swap to a "clean" stream end up on a black screen until the ad is over. The picture-by-picture feed stays clean, so playback carries on, at 360p for the length of the break, and goes back to full quality afterwards.

<p align="center">
  <img src="assets/popup.png" alt="The extension popup: active, paused and server unreachable" width="100%">
</p>

## How it works

```mermaid
sequenceDiagram
    participant P as Twitch player
    participant S as Playlist server
    participant T as Twitch
    P->>S: playlist request (redirected by the extension)
    S->>T: fetch playlist
    T-->>S: playlist (with an ad, during a break)
    S->>T: during a break: fetch the live 360p picture-by-picture playlist
    T-->>S: playlist without the ad
    S-->>P: playlist with the break replaced
    P->>T: download video segments directly
```

- The extension only redirects one request, the stream playlist from `usher.ttvnw.net`. It does not touch the page.
- If the server is down, the extension steps aside and Twitch plays as usual, with ads, instead of breaking.
- If Twitch already serves you without ads, the extension leaves the request alone. You get Twitch's own full-quality stream and the server never sees that channel. It knows this in two ways: the `show_ads` and `hide_ads` flags in the player's own playback token (Turbo), and the Twitch page showing that you are subscribed to the channel you are watching. The page check cannot tell whether the channel gives subscribers an ad-free stream. If an ad plays on such a channel, the channel goes back to the server until you restart the browser. The first time you open a channel you are subscribed to, it still goes through the server, and the next load or reload of that channel skips it.
- The extension's static rules also block a few ad and tracker domains.

## Quick start

1. **Install the extension** from the [Chrome Web Store](https://chromewebstore.google.com/detail/twitch-adblock/jddamdboodkcdohnjipaidbfcfjgpjho) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/twitch-adblock/).
2. **Reload your Twitch tabs.** The extension uses the server at `https://adblock.muleyo.dev` by default, so there is nothing to set up.
3. Check the popup. The status card says Active when the server answers.

Want your own server instead? See [Run your own server](#run-your-own-server).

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

## Run your own server

The extension works with the server at `https://adblock.muleyo.dev` out of the box. To run your own you need Docker or Node 18+ and an https address, for example a Cloudflare tunnel. No Twitch account is needed, and no Turbo.

```sh
cp .env.example .env     # fill in TUNNEL_TOKEN and PUBLIC_URL
docker compose --profile named up -d --build
```

Then enter the address in the popup under Server. Setup steps, all settings, endpoints and troubleshooting are in the **[server documentation](server/README.md)**.

Using one Twitch account for several people may go against Twitch's terms, and a login does not make ads go away. Run it without one if you can.

## Privacy and security

- The extension sends the channel name you open, and your IP address, to its server. By default that is `https://adblock.muleyo.dev`, run by the project. It sends no login, cookies or page content. You can point it at your own server in the popup. See [PRIVACY.md](PRIVACY.md).
- The extension counts ads locally: while you watch a channel it asks its server for `/ads/<channel>` (the channel name it already sends) and keeps the totals in your browser's extension storage. The totals are never sent anywhere, and the popup can reset them.
- The server writes no logs and keeps everything in memory. More in the [server documentation](server/README.md#security-and-privacy).
- **Support streamers** (off by default) opens a small muted second Twitch player in a corner of the page. It runs in your own Twitch session, so Twitch serves and counts the ads exactly as it would for any viewer, and your main player stays ad-free. While it is on, that player's requests are neither redirected nor blocked, so Twitch's ad and tracking requests from it go through. It also plays the stream a second time (at the lowest quality), so it uses some bandwidth and the streamer sees one extra viewer. Whether a small muted player counts as a valid ad view is up to Twitch and the advertisers.

## Troubleshooting

| Problem | Likely cause |
| --- | --- |
| The popup says "Server unreachable" | The server is not running or the address is wrong. Open `<address>/health`, it should say `ok`. |
| Twitch still plays its own ads in Firefox | In `about:addons`, open Twitch Adblock, then Permissions, and allow access to `usher.ttvnw.net` and the `twitch.tv` sites. Also check that the add-on may run in private windows if you use one, then reload the Twitch tab. In the developer tools Network tab, filtering for `muleyo` should show `master/<channel>.m3u8` and `media/<channel>/…` requests. |
| Ads still show | Another extension is interfering, the status card says Paused or unreachable, or the ad is requested by the player itself rather than the stream (not covered). The ad swap leaves audio-only players alone: they keep Twitch's playlist, ad included. During a break the picture is 360p, whatever quality you picked. |
| Nothing happens after changing the address | Reload your Twitch tabs. |

Problems with a server you run yourself are covered in its [troubleshooting section](server/README.md#troubleshooting).

## Development

```
chrome/    Chromium extension (Manifest V3)
firefox/   Firefox extension (Manifest V3, Firefox 140+)
server/    Playlist server, Dockerfile, tests and its documentation
assets/    Logo and README images
```

The extension is a single declarativeNetRequest redirect plus a popup. `chrome/` and `firefox/` share the same code, only the manifests differ.

Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

Releases are built by a GitHub Actions workflow when a version tag such as `v6.0.3` is pushed. The version in the manifests is set from the tag, so the manifests in the repository carry the placeholder `0.0.0`.

## Support the project

Running the server costs money. If the extension is useful to you, you can chip in:

[**Donate**](https://pay.muleyo.dev/?donation=true)

Questions and help: [Discord](https://discord.gg/cmH7WYUxkq), or [open an issue](https://github.com/muleyo/VideoAdBlockForTwitch/issues).

## License

[GPL-3.0](LICENSE)
