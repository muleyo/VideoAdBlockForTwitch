# Twitch Turbo sharing server

An optional server for the [Twitch Adblock](../README.md) extension that shares a **Twitch Turbo** account. The extension sends the Twitch player's stream playlist request to it, the server fetches the playlist as the Turbo account, and Twitch serves it without ads. The video itself still comes straight from Twitch, only small playlist files go through the server.

The extension works without it and uses no server by default. Run one only if you have a Twitch account with Turbo and want to share it (with yourself on other devices, or with friends). The server is a good fit for that and for nothing else: there is no public server, and without Turbo it has nothing to offer.

- One file of Node, no dependencies (`server.mjs`).
- **Requires** a Twitch account with an active Turbo subscription (`TWITCH_AUTH_TOKEN`). The server refuses to start without one.
- It writes no logs and keeps everything in memory.
- Playback needs an **https** address in front of it. Twitch's player refuses plain `http` playlists.
- Twitch can flag a Turbo account that many people use. See [Twitch account](#twitch-account).

## Contents

- [Twitch account](#twitch-account)
- [Run it with Docker](#run-it-with-docker)
- [Run it without Docker](#run-it-without-docker)
- [Connect the extension](#connect-the-extension)
- [Settings](#settings)
- [How it behaves](#how-it-behaves)
- [Endpoints](#endpoints)
- [Security and privacy](#security-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Tests](#tests)

## Twitch account

You need a Twitch account with Turbo. The server fetches playlists as that account, so it needs the account's `auth-token` cookie:

1. Log in to twitch.tv with the Turbo account in a browser.
2. Open the developer tools (F12), then Storage (Firefox) or Application (Chrome), Cookies, `https://www.twitch.tv`.
3. Copy the value of the `auth-token` cookie (about 30 letters and digits). That is `TWITCH_AUTH_TOKEN`.

Treat it like a password: anyone who has it can use the account. Logging out of twitch.tv in that browser, or changing the password, makes Twitch refuse the token. Restart the server after changing it.

The server asks Twitch every 10 minutes (and at startup) whether the account really gets ad-free streams, so a lapsed subscription does not go unnoticed: see [Endpoints](#endpoints).

**Risk.** Using one Turbo account for several people may go against Twitch's terms, and Twitch can flag or restrict an account that is used from many places. Use it at your own risk, and preferably not with an account you can't afford to lose.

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

2. Put the token into `.env` as `TWITCH_AUTH_TOKEN` (see [Twitch account](#twitch-account)). The compose file refuses to start without it.
3. In Cloudflare, open Zero Trust → Networks → Tunnels and create a tunnel of type Cloudflared. Copy its token into `TUNNEL_TOKEN` in `.env`.
4. In the tunnel's Public Hostname tab, add a hostname on your domain, for example `turbo.example.com`, with service type `HTTP` and URL `server:8787`.
5. Put the public address into `.env` as `PUBLIC_URL`, for example `https://turbo.example.com` (no trailing slash).
6. Start it:

   ```sh
   docker compose --profile named up -d --build
   ```

7. Open `https://turbo.example.com/health`. It should say `ok`.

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
TWITCH_AUTH_TOKEN=<auth-token cookie> node server/server.mjs
```

Node 18 or newer. It listens on `127.0.0.1:8787`. Put an https address in front of it, for example a Cloudflare tunnel:

```sh
cloudflared tunnel --url http://127.0.0.1:8787
```

Give the printed address to the extension, and set `PUBLIC_URL` to the same address so the playlists point back at it. Plain `http://127.0.0.1` is only good for checking `/health`: the player rejects `http` playlists, and Chromium also blocks twitch.tv from reaching `127.0.0.1` ("local network access").

## Connect the extension

1. Open the extension's popup.
2. Open Server and enter your address, for example `https://turbo.example.com`. Leave it empty to use no server (the default).
3. Reload your Twitch tabs.

The status card in the popup says Active when the server's `/health` returns `ok`.

## Settings

Environment variables. The compose file passes them through from `.env`. Everything else (rate limits, cache and liveness timings) is fixed.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TWITCH_AUTH_TOKEN` | required | `auth-token` cookie of a Twitch account with Turbo. See [Twitch account](#twitch-account) |
| `PUBLIC_URL` | from the request | Base address written into playlists, for example `https://example.com`. Set it behind a tunnel or proxy |
| `TRUST_PROXY` | `false` | Take the client IP from `CF-Connecting-IP`. Only set it when the server is reachable solely through the Cloudflare tunnel (the compose file does) |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Listen address (the Docker image sets `HOST=0.0.0.0`) |
| `TUNNEL_TOKEN` | none | Token of the named Cloudflare tunnel. Read by the compose file, not by the server |

## How it behaves

- **Caching.** One session per live channel, playlists cached for about 1.5 seconds, so many viewers cost Twitch one request.
- **Liveness.** Cached streams that nobody is fetching are probed. A stream that has ended (404/410, `#EXT-X-ENDLIST`, expired session) or fails three probes in a row is dropped, and the next request for that streamer caches it again.
- **Account check.** At startup and every 10 minutes the server asks Twitch for a playback token for the channel `twitch` as your account and reads whether Twitch serves it ad-free (Turbo). If Twitch is unreachable or errors, the last answer stays.
- **Health.** `GET /health` returns `ok` only while the account really gets ad-free streams. While a Twitch page is open the extension checks it every 30 seconds, and not at all otherwise. If the server is down or unhealthy, the extension steps aside and Twitch plays as usual, with ads, rather than handing you a playlist that has them.
- **A refused token.** If Twitch refuses the token (expired, revoked, account closed), `/health` returns 503 and playlist requests fail with 502. The server never falls back to fetching logged out. The check clears this by itself if Twitch accepts the token again.
- **Limits.** Per-client rate and channel limits, separate global caps for new streams and playlist refreshes, and an 8 second timeout on every request to Twitch.
- **Only Twitch.** The server only contacts `*.ttvnw.net` and `*.twitch.tv`, whatever a playlist says, and removes the requester's IP address that Twitch puts into playlists.

## Endpoints

| Path | Returns |
| --- | --- |
| `GET /health` | `ok` (200) while the account gets ad-free streams, otherwise `unhealthy` (503). The body says nothing about the account |
| `GET /master/<channel>.m3u8` | The master playlist for a live channel. The optional `?codecs=av1,h265,h264` lists what the player can decode, which is how 1440p (HEVC) shows up. Unknown or offline channels get 404, a refused token 502 |
| `GET /media/<channel>/<index>.m3u8` | One quality's media playlist. The master points at these |

There are no other paths, and only `GET`, `HEAD` and `OPTIONS` are accepted.

## Security and privacy

- **No logs.** The server writes none. In the Docker setup, Docker stores none either. Client addresses (for rate limiting) and the list of cached streams live in memory only and are discarded when idle, within minutes. Cloudflare, which carries the traffic through the tunnel, can still see requests and addresses on its side.
- **Public by design.** Anyone who knows the address can use the server, and with it the account. There is no login on it. Keep the address to people you trust, put Cloudflare rate-limiting or WAF rules in front, and watch the account.
- **CORS is open** (`*`). The extension redirects the player's request, and the browser then sends `Origin: null`, so an origin allow-list would break playback.
- **The token stays in the environment.** It is sent to `gql.twitch.tv` and nowhere else.
- **The server proxies nothing but playlists.** Video segments are fetched by the player from Twitch's CDN.

## Troubleshooting

| Problem | Likely cause |
| --- | --- |
| The popup says "Server unreachable" | The server isn't running or the address is wrong. Open `<address>/health`, it should say `ok`. |
| The popup says "Server needs attention", or `/health` returns 503 | Twitch does not serve the account ad-free streams: no Turbo (for example the subscription ended), or Twitch refuses the token (logged out, expired, password changed). Get a fresh `auth-token` and restart the server. Right after a start `/health` stays 503 for a moment until the first check is done. |
| The server won't start | `TWITCH_AUTH_TOKEN` is missing or malformed, or another setting is invalid. Run `docker compose run --rm server` (or `node server/server.mjs`) in the foreground to read the message. |
| The video never loads and the console mentions "local network access" | Chromium blocks twitch.tv from reaching `127.0.0.1`. Use an https address, for example a tunnel. |
| The video stops after one playlist with `http://127.0.0.1` | Twitch's player only accepts https playlist addresses. Use an https address. |
| The playlists point at the wrong address | Set `PUBLIC_URL` to the address viewers use. |
| Every client is rate limited behind the tunnel | Set `TRUST_PROXY=true` so the client IP comes from `CF-Connecting-IP`, and only do that when nothing but the tunnel can reach the server. |
| Nothing happens after changing the address | Reload your Twitch tabs. |

## Tests

```sh
node --test --test-force-exit server/*.test.mjs
```

Node 22 or newer. The tests start the real server against a mocked Twitch.
