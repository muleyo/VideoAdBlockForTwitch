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
  <a href="#run-the-server">Server</a> ·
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
- The extension's static rules also block a few ad and tracker domains.

## Quick start

1. **Install the extension** from the [Chrome Web Store](https://chromewebstore.google.com/detail/twitch-adblock/jddamdboodkcdohnjipaidbfcfjgpjho) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/twitch-adblock/).
2. **Reload your Twitch tabs.** The extension uses the server at `https://adblock.muleyo.dev` by default, so there is nothing to set up.
3. Check the popup. The status card says Active when the server answers.

Want your own server instead? See [Run the server](#run-the-server) and enter its address in the popup under Server.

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

## Run the server

The server needs no Twitch account, and no Turbo. A login is optional: the `auth-token` cookie of an account goes into `TWITCH_AUTH_TOKEN` and the server fetches as that account, and if Twitch ever refuses it the server carries on logged out. A login does not make ads go away: Twitch flagged the Turbo subscription of the account this project used, because it served many people. Using one account for several people may go against Twitch's terms. That is your decision and your account.

### Docker

```sh
cp .env.example .env
```

Fill in `.env`, then pick one:

| Profile | Command | Address |
| --- | --- | --- |
| `named` | `docker compose --profile named up -d --build` | Stable. Create a named Cloudflare tunnel, point its public hostname at `http://server:8787`, and put the tunnel token in `TUNNEL_TOKEN` and the public address in `PUBLIC_URL`. Needs a domain on Cloudflare. |
| `quick` | `docker compose --profile quick up --build` | Random `trycloudflare.com` address that changes on every restart, limited to 200 in-flight requests, no uptime guarantee. For testing only. |

The server container publishes no port, only the tunnel reaches it. It runs as an unprivileged user with a read-only filesystem and no extra capabilities. The server and the `named` tunnel use `logging: none`, so `docker compose logs` is empty. To see why the server refuses to start (a bad setting), run `docker compose run --rm server`, which prints the startup message in your terminal. The `quick` tunnel keeps its logs because the address is printed there; it is for testing only.

### Without Docker

```sh
TWITCH_AUTH_TOKEN=... node server/server.mjs
```

Node 18 or newer, no dependencies. It listens on `127.0.0.1:8787`. Twitch's player only accepts https playlist addresses, so playback needs an https address in front of it, for example `cloudflared tunnel --url http://127.0.0.1:8787`, and that address goes into the extension's Server field. Plain `http://127.0.0.1` is only good for checking `/health`. Without a token the server fetches as a logged-out viewer.

### Settings

All optional. A value that is not a positive number stops the server at startup.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TWITCH_AUTH_TOKEN` | none | `auth-token` cookie of an account to fetch as. Optional, and dropped for good if Twitch refuses it |
| `PUBLIC_URL` | from request | Base address written into playlists, for example `https://example.com` |
| `TRUST_PROXY` | `false` | Take the client IP from `CF-Connecting-IP`. Only set it when the server is reachable solely through the tunnel (the compose file does) |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Listen address (the image sets `HOST=0.0.0.0`) |
| `SUPPORTED_CODECS` | `h264` | Codecs requested from Twitch when the viewer's player doesn't say what it supports. Players that do (the extension forwards it) get what they can decode, which is how 1440p, offered as HEVC, shows up |
| `RATE_PER_SEC` | `20` | Requests per second per client (IPv6 counted per /64), burst is twice that |
| `CHANNELS_PER_IP` | `20` | Distinct channels one client may open per minute |
| `MAX_CHANNELS` | `1000` | Streams kept in memory, least recently used is dropped |
| `UPSTREAM_MASTER_PER_SEC` | `20` | Requests to Twitch for new streams, all clients together |
| `UPSTREAM_MEDIA_PER_SEC` | `150` | Playlist refresh requests to Twitch, all clients together |
| `LIVENESS_INTERVAL_SEC` | `60` | A cached stream nobody has fetched for this long is probed |
| `LIVENESS_BATCH` | `100` | Most streams probed per sweep |
| `NEGATIVE_TTL_SEC` | `5` | How long an offline channel is remembered |
| `DIRECT_MEDIA` | `false` | `true`: the master lists Twitch's own media playlist URLs, so viewers poll Twitch directly and the server only serves masters. Experimental. Playlist URLs expire with Twitch's 20 minute token, so the player has to fetch a new master by itself, and Twitch sees the viewers' own addresses polling one session. Needs no change in the extension. Needs `BLOCK_ADS=false`, so there is no ad swap |
| `REQUIRE_TURBO` | `false` | `true`: the server asks Twitch every `ACCOUNT_CHECK_SEC` whether the account has Turbo, and `/health` returns 503 when it doesn't, so the extension steps aside instead of serving ads. For hosts who rely on a Turbo account. Needs `TWITCH_AUTH_TOKEN`, and the server refuses to start if Twitch rejects the token |
| `ACCOUNT_CHECK_SEC` | `600` | With `REQUIRE_TURBO`: how often the server asks Twitch whether the account has Turbo |
| `BLOCK_ADS` | `true` | While a playlist carries an ad, the server serves the live stream's picture-by-picture playlist (360p, no ads) for the length of the break instead, and counts the ads that way. The extension shows "Blocking ads..." on the player meanwhile. `false` turns the swap off and serves Twitch's playlists as they come. Cannot be combined with `DIRECT_MEDIA` |
| `CLIENT_MISS_PER_SEC` | `6` | Requests per second one client may make that cost a request to Twitch (not served from the cache), burst is twice that |
| `STATS` | `true` | `false` turns the ad statistics off |
| `STATS_MAX_CHANNELS` | `200` | Channels whose ads are counted at once |
| `STATS_POLL_SEC` | `6` | How often a watched channel's logged-out reference playlist is polled for ads |
| `STATS_PER_SEC` | `20` | Requests per second to Twitch for the statistics, all channels together. A separate budget, playback never waits for it |

### How the server behaves

- **Caching.** One session per live channel, playlists cached for about 1.5 seconds, so many viewers cost Twitch one request.
- **Liveness.** Cached streams that nobody is fetching are probed. A stream that has ended (404/410, `#EXT-X-ENDLIST`, expired session) or fails three probes in a row is dropped, and the next request for that streamer caches it again.
- **Health.** `GET /health` returns `ok` while the server runs, or 503 when `REQUIRE_TURBO` is on and Twitch says the account has no Turbo. While a Twitch page is open the extension checks it every 30 seconds, and not at all otherwise.
- **Ad swap (`BLOCK_ADS`, on by default).** When a playlist shows an ad (a break, or a preroll when a stream starts), the server answers with the matching stretch of the same broadcast from its picture-by-picture session instead: 360p, no ads. The two are lined up by their program date times, and the server numbers what it serves itself so the player sees one continuous stream when the picture changes and when it changes back. What it can't do: players that pick an HEVC or AV1 variant keep Twitch's playlist, and so do audio-only players, because only H.264 can take the 360p stream in its place; the picture is 360p for the whole break; and the streamer is not paid for those ads. It relies on how Twitch serves picture-by-picture, which can change at any time.
- **Statistics.** By default the ads the swap covered are counted (each once). With `BLOCK_ADS=false` the numbers come from a logged-out reference session instead, which works like this: for every channel somebody watches, the server polls one logged-out playlist (lowest quality, playlist only, no video) and counts the ads in it, which are the ads a regular viewer would have gotten. `GET /ads/<channel>` returns `{ "n": ads, "s": seconds, "age": ms }`. Counters are per channel, live in memory and are dropped 90 seconds after the last viewer. The first session of a channel also sees its preroll, later viewers' prerolls are not counted, so the numbers are an estimate. Twitch sees one extra logged-out viewer per watched channel. The answer is public, so anyone can poll it and tell that somebody on this server watches a channel.
- **Limits.** Per-client rate and channel limits, separate global caps for new streams and playlist refreshes, and an 8 second timeout on every request to Twitch.
- **Only Twitch.** The server only contacts `*.ttvnw.net` and `*.twitch.tv`, whatever a playlist says, and removes the requester's IP address that Twitch puts into playlists.

Run the tests with `node --test --test-force-exit server/*.test.mjs` (Node 22 or newer). They start the real server against a mocked Twitch.

## Privacy and security

- The extension sends the channel name you open, and your IP address, to its server. By default that is `https://adblock.muleyo.dev`, run by the project. It sends no login, cookies or page content. You can point it at your own server in the popup. See [PRIVACY.md](PRIVACY.md).
- The extension counts ads locally: while you watch a channel it asks its server for `/ads/<channel>` (the channel name it already sends) and keeps the totals in your browser's extension storage. The totals are never sent anywhere, and the popup can reset them.
- **Support streamers** (off by default) opens a small muted second Twitch player in a corner of the page. It runs in your own Twitch session, so Twitch serves and counts the ads exactly as it would for any viewer, and your main player stays ad-free. While it is on, that player's requests are neither redirected nor blocked, so Twitch's ad and tracking requests from it go through. It also plays the stream a second time (at the lowest quality), so it uses some bandwidth and the streamer sees one extra viewer. Whether a small muted player counts as a valid ad view is up to Twitch and the advertisers.
- The server writes no logs. In the Docker setup, Docker stores none either (`logging: none`). Client addresses (for rate limiting) and the list of cached streams live in memory only and are discarded when idle, within minutes. Cloudflare, which carries the traffic through the tunnel, can still see requests and addresses on its side.
- Anyone who knows the server address can use it, and the account if you set one. There is no login on the server, and since this repository is public, an address built into the extension is public too. Put Cloudflare rate-limiting or WAF rules in front, and watch the account.
- CORS is open (`*`). The extension redirects the player's request, and the browser then sends `Origin: null`, so an origin allow-list would break playback.
- The account token, if you set one, lives only in the server's environment. It is sent to `gql.twitch.tv` and nowhere else.

## Troubleshooting

| Problem | Likely cause |
| --- | --- |
| The popup says "Server unreachable" | The server is not running or the address is wrong. Open `<address>/health`, it should say `ok`. |
| Twitch still plays its own ads in Firefox | In `about:addons`, open Twitch Adblock, then Permissions, and allow access to `usher.ttvnw.net` and the `twitch.tv` sites. Also check that the add-on may run in private windows if you use one, then reload the Twitch tab. In the developer tools Network tab, filtering for `muleyo` should show `master/<channel>.m3u8` and `media/<channel>/…` requests. |
| "Server needs attention" | `/health` did not return `ok`. With `REQUIRE_TURBO=true` that means Twitch says the account has no Turbo (for example the subscription ended). The server logs nothing at runtime, so open `<address>/health` to check, and restart it after changing the token. |
| The video never loads and the console mentions "local network access" | Chromium blocks twitch.tv from reaching `127.0.0.1`. Use an https address, for example a tunnel. |
| The video stops after one playlist with `http://127.0.0.1` | Twitch's player only accepts https playlist addresses. Use an https address. |
| Ads still show | Another extension is interfering, the status card says Paused or unreachable, or the ad is requested by the player itself rather than the stream (not covered). The ad swap also leaves two cases alone: players that pick an HEVC or AV1 variant (for example 1440p) and audio-only players keep Twitch's playlist, ad included. During a break the picture is 360p. |
| Nothing happens after changing the address | Reload your Twitch tabs. |

## Development

```
chrome/    Chromium extension (Manifest V3)
firefox/   Firefox extension (Manifest V3, Firefox 140+)
server/    Playlist server, Dockerfile and tests
assets/    Logo and README images
```

The extension is a single declarativeNetRequest redirect plus a popup. `chrome/` and `firefox/` share the same code, only the manifests differ.

Releases are built by a GitHub Actions workflow when a version tag such as `v6.0.3` is pushed. The version in the manifests is set from the tag, so the manifests in the repository carry the placeholder `0.0.0`.

## Support the project

Running the server costs money. If the extension is useful to you, you can chip in:

[**Donate**](https://pay.muleyo.dev/?donation=true)

Questions and help: [Discord](https://discord.gg/cmH7WYUxkq), or [open an issue](https://github.com/muleyo/VideoAdBlockForTwitch/issues).

## License

[GPL-3.0](LICENSE)
