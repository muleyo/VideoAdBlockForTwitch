# Security policy

## Reporting a vulnerability

Please don't open a public issue for a security problem. Use GitHub's private reporting instead: go to the [Security tab](https://github.com/muleyo/VideoAdBlockForTwitch/security) of this repository and choose "Report a vulnerability". Include what you found, how to reproduce it, and what an attacker could do with it.

You'll get an answer within a few days. After a fix is released the report can be made public, and you're welcome to be credited if you want.

## What is covered

- The extension: the hook it adds to Twitch's player worker (`swaplib.js`, `worker.js`, `inject.js`), how it handles the viewer's Twitch sign-in, the optional redirect rule, the content scripts, the popup and the permissions it asks for.
- The optional Turbo server in `server/`: playlist handling, rate limits, the `/health` endpoint, anything that could turn it into an open proxy, leak a Twitch token or expose which viewer watches what.
- The release workflow in `.github/`: anything that could expose the store or signing secrets or let someone publish a build.
- The public server at `https://adblock.muleyo.dev` (if it is running), within what's listed above. Please don't run load tests or anything that disrupts it for other people.

## What is not covered

- Ads that still show, or Twitch changing how it serves ads. Open a normal issue for those.
- Twitch's terms of service, or what happens to an account that is used with this project.
- Servers run by other people, and the Cloudflare or Twitch services themselves. Report those to their owners.
- Findings that need a modified browser, a malicious extension already installed, or physical access to the machine.

## Supported versions

Only the latest release of the extension and the current `master` branch of the server get fixes.

## Good to know

- The server writes no logs and holds nothing about viewers beyond a few minutes of rate-limit state in memory, so there is nothing to leak from a log file. See [PRIVACY.md](PRIVACY.md) and the [server documentation](server/README.md#security-and-privacy).
- Without a server the extension talks to Twitch only; the viewer's sign-in goes to Twitch's API in one request and is never stored or sent elsewhere. With a Turbo server it sends that server the channel name and the visitor's IP address, and the server contacts nothing but `*.ttvnw.net` and `*.twitch.tv`.
