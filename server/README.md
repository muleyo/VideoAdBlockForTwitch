# Twitch Adblock server

The playlist server behind the [Twitch Adblock](../README.md) extension. The extension sends the Twitch player's stream playlist request to it. When a playlist has an ad in it, the server answers with the matching stretch of the same broadcast's ad-free 360p feed (the stream Twitch serves for picture-by-picture) instead. The video itself still comes straight from Twitch, only small playlist files go through the server.

You don't need to run one: the extension uses `https://adblock.muleyo.dev` by default. Run your own if you want to control where your playlist requests go, or to share one with friends.

- One file of Node, no dependencies (`server.mjs`, plus `adswap.mjs` for the playlist rewrite).
- No Twitch account needed. A login is optional (see [Twitch account](#twitch-account)).
- It writes no logs and keeps everything in memory.
- Playback needs an **https** address in front of it. Twitch's player refuses plain `http` playlists.

## Contents

- [Run it with Docker](#run-it-with-docker)
- [Run it without Docker](#run-it-without-docker)
- [Connect the extension](#connect-the-extension)
- [Settings](#settings)
- [Twitch account](#twitch-account)
- [How it behaves](#how-it-behaves)
- [Endpoints](#endpoints)
- [Security and privacy](#security-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Tests](#tests)

## Run it with Docker

The compose file in the repository root starts the server and a Cloudflare tunnel that gives it an https address. The server container publishes no port, only the tunnel reaches it. It runs as an unprivileged user with a read-only filesystem and no extra capabilities.

### Named tunnel (recommended)

A stable address on your own domain. Needs a domain on Cloudflare (the free plan is enough).

1. Clone the repository and copy the settings file:

   ```sh
   git clone https://github.com/muleyo/VideoAdBlockForTwitch.git
   cd VideoAdBlockForTwitch
   cp .env.example .env
   ```

2. In Cloudflare, open Zero Trust → Networks → Tunnels and create a tunnel of type Cloudflared. Copy its token into `TUNNEL_TOKEN` in `.env`.
3. In the tunnel's Public Hostname tab, add a hostname on your domain, for example `adblock.example.com`, with service type `HTTP` and URL `server:8787`.
4. Put the public address into `.env` as `PUBLIC_URL`, for example `https://adblock.example.com` (no trailing slash).
5. Start it:

   ```sh
   docker compose --profile named up -d --build
   ```

6. Open `https://adblock.example.com/health`. It should say `ok`.

To update: `git pull`, then run the same `up -d --build` command again.

### Quick tunnel (testing only)

```sh
docker compose --profile quick up --build
```

You get a random `trycloudflare.com` address that changes on every restart, is limited to 200 in-flight requests and has no uptime guarantee. The address is printed in the log, so this profile keeps its logs. Don't use it for anything you want to keep running.

### Logs

The server and the named tunnel use `logging: none`, so `docker compose logs` is empty on purpose. To see why the server refuses to start (a bad setting), run it in the foreground once:

```sh
docker compose run --rm server
```

It prints the startup message in your terminal.

## Run it without Docker

```sh
node server/server.mjs
```

Node 18 or newer. It listens on `127.0.0.1:8787`. Put an https address in front of it, for example a Cloudflare tunnel:

```sh
cloudflared tunnel --url http://127.0.0.1:8787
```

Give the printed address to the extension, and set `PUBLIC_URL` to the same address so the playlists point back at it. Plain `http://127.0.0.1` is only good for checking `/health`: the player rejects `http` playlists, and Chromium also blocks twitch.tv from reaching `127.0.0.1` ("local network access").

## Connect the extension

1. Open the extension's popup.
2. Open Server and enter your address, for example `https://adblock.example.com`. Leave it empty to use the default server.
3. Reload your Twitch tabs.

The status card in the popup says Active when the server answers `/health`.

## Settings

Environment variables, all optional. The compose file passes them through from `.env`. Everything else (rate limits, cache and liveness timings) is fixed.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PUBLIC_URL` | from the request | Base address written into playlists, for example `https://example.com`. Set it behind a tunnel or proxy |
| `TWITCH_AUTH_TOKEN` | none | `auth-token` cookie of a Twitch account to fetch as. Optional, and dropped for good if Twitch refuses it. See [Twitch account](#twitch-account) |
| `BLOCK_ADS` | `true` | While a playlist carries an ad, serve the live stream's picture-by-picture playlist (360p, no ads) for the length of the break instead, and count the ads that way. The extension shows "Blocking ads..." on the player meanwhile. `false` turns the swap off and serves Twitch's playlists as they come |
| `REQUIRE_TURBO` | `false` | `true`: ask Twitch every 10 minutes whether the account has Turbo, and let `/health` return 503 when it doesn't, so the extension steps aside instead of serving ads. For hosts who rely on a Turbo account. Needs `TWITCH_AUTH_TOKEN`, and the server refuses to start if Twitch rejects the token |
| `TRUST_PROXY` | `false` | Take the client IP from `CF-Connecting-IP`. Only set it when the server is reachable solely through the Cloudflare tunnel (the compose file does) |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Listen address (the Docker image sets `HOST=0.0.0.0`) |
| `TUNNEL_TOKEN` | none | Token of the named Cloudflare tunnel. Read by the compose file, not by the server |

## Twitch account

The server works without one and fetches as a logged-out viewer. If you set `TWITCH_AUTH_TOKEN` it fetches as that account instead:

- Get the value from the `auth-token` cookie of a logged-in twitch.tv session (browser developer tools, Storage or Application tab, Cookies).
- If Twitch ever refuses the token (expired, revoked, account closed), the server drops it for good and carries on logged out. Restart it after changing the token.
- A login does not make ads go away. Twitch flagged the Turbo subscription of the account this project used, because it served many people.
- Using one account for several people may go against Twitch's terms. That is your decision and your account.

## How it behaves

- **Caching.** One session per live channel, playlists cached for about 1.5 seconds, so many viewers cost Twitch one request.
- **Liveness.** Cached streams that nobody is fetching are probed. A stream that has ended (404/410, `#EXT-X-ENDLIST`, expired session) or fails three probes in a row is dropped, and the next request for that streamer caches it again.
- **Health.** `GET /health` returns `ok` while the server runs, or 503 when `REQUIRE_TURBO` is on and Twitch says the account has no Turbo. While a Twitch page is open the extension checks it every 30 seconds, and not at all otherwise. If the server is down, the extension steps aside and Twitch plays as usual.
- **Ad swap (`BLOCK_ADS`, on by default).** When a playlist shows an ad (a break, or a preroll when a stream starts), the server answers with the matching stretch of the same broadcast from its picture-by-picture session instead: 360p, no ads. The two are lined up by their program date times, and the server numbers what it serves itself so the player sees one continuous stream when the picture changes and when it changes back. If the live stream hasn't caught up with the start of a break yet, the server waits a poll instead of showing the ad.
- **What the swap can't do.** Audio-only players keep Twitch's playlist, because there is no picture to replace. Every video quality, 1440p HEVC and AV1 included, gets the 360p stream for the break, and the player switches its decoder at the cut. The picture is 360p for the whole break. The streamer is not paid for those ads. It relies on how Twitch serves picture-by-picture, which can change at any time.
- **Statistics.** By default the ads the swap covered are counted, each once. With `BLOCK_ADS=false` the numbers come from a logged-out reference session instead: for every channel somebody watches, the server polls one logged-out playlist (lowest quality, playlist only, no video) and counts the ads in it, which are the ads a regular viewer would have gotten. Twitch then sees one extra logged-out viewer per watched channel. The first session of a channel also sees its preroll, later viewers' prerolls are not counted, so the numbers are an estimate. Counters are per channel, live in memory and are dropped 90 seconds after the last viewer.
- **Limits.** Per-client rate and channel limits, separate global caps for new streams and playlist refreshes, and an 8 second timeout on every request to Twitch.
- **Only Twitch.** The server only contacts `*.ttvnw.net` and `*.twitch.tv`, whatever a playlist says, and removes the requester's IP address that Twitch puts into playlists.

## Endpoints

| Path | Returns |
| --- | --- |
| `GET /health` | `ok` (200), or 503 with `REQUIRE_TURBO` when the account has no Turbo |
| `GET /master/<channel>.m3u8` | The master playlist for a live channel. The optional `?codecs=av1,h265,h264` lists what the player can decode, which is how 1440p (HEVC) shows up. Unknown or offline channels get 404 |
| `GET /media/<channel>/<index>.m3u8` | One quality's media playlist. The master points at these, they are what the ad swap rewrites |
| `GET /ads/<channel>` | `{ "n": ads, "s": ad seconds, "age": ms since counting started, "blocking": true while a swap ran in the last 6 seconds }` |

There are no other paths, and only `GET`, `HEAD` and `OPTIONS` are accepted.

## Security and privacy

- **No logs.** The server writes none. In the Docker setup, Docker stores none either. Client addresses (for rate limiting) and the list of cached streams live in memory only and are discarded when idle, within minutes. Cloudflare, which carries the traffic through the tunnel, can still see requests and addresses on its side.
- **Public by design.** Anyone who knows the address can use the server, and the account if you set one. There is no login on it, and an address built into the extension is public too. Put Cloudflare rate-limiting or WAF rules in front, and watch the account.
- **`/ads` is readable by anyone.** Someone who polls it can tell that somebody on your server watches a channel, but not who.
- **CORS is open** (`*`). The extension redirects the player's request, and the browser then sends `Origin: null`, so an origin allow-list would break playback.
- **The token stays in the environment.** If you set one, it is sent to `gql.twitch.tv` and nowhere else.
- **The server proxies nothing but playlists.** Video segments are fetched by the player from Twitch's CDN.

## Troubleshooting

| Problem | Likely cause |
| --- | --- |
| The popup says "Server unreachable" | The server isn't running or the address is wrong. Open `<address>/health`, it should say `ok`. |
| The popup says "Server needs attention" | `/health` did not return `ok`. With `REQUIRE_TURBO=true` that means Twitch says the account has no Turbo (for example the subscription ended). The server logs nothing at runtime, so open `<address>/health` to check, and restart it after changing the token. |
| The server won't start | A setting is invalid. Run `docker compose run --rm server` (or `node server/server.mjs`) in the foreground to read the message. |
| The video never loads and the console mentions "local network access" | Chromium blocks twitch.tv from reaching `127.0.0.1`. Use an https address, for example a tunnel. |
| The video stops after one playlist with `http://127.0.0.1` | Twitch's player only accepts https playlist addresses. Use an https address. |
| The playlists point at the wrong address | Set `PUBLIC_URL` to the address viewers use. |
| Every client is rate limited behind the tunnel | Set `TRUST_PROXY=true` so the client IP comes from `CF-Connecting-IP`, and only do that when nothing but the tunnel can reach the server. |
| Ads still show | The player is audio-only, which keeps Twitch's playlist. Or the ad is requested by the player itself rather than the stream, which isn't covered. |
| Nothing happens after changing the address | Reload your Twitch tabs. |

## Tests

```sh
node --test --test-force-exit server/*.test.mjs
```

Node 22 or newer. The tests start the real server against a mocked Twitch.
