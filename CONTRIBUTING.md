# Contributing

Thanks for helping. Bug reports, fixes and ideas are all welcome.

## Reporting a bug

Open an [issue](https://github.com/muleyo/VideoAdBlockForTwitch/issues) and include:

- browser and version, and the extension version (shown in the popup)
- the channel and the time (with timezone) when it happened
- what you expected and what you got, with a screenshot if it helps
- whether other ad blockers or extensions were on

If the status card in the popup says Paused or unreachable, say so. For a problem on a server you run yourself, check the [server troubleshooting](server/README.md#troubleshooting) first.

Security problems don't go in public issues, see [SECURITY.md](SECURITY.md).

## Suggesting a change

For anything bigger than a small fix, open an issue first so we can agree on the direction before you spend time on it. Things this project will not take: logging, analytics, or anything that sends data anywhere but to Twitch (and, for the optional Turbo server, more than the channel name and IP address).

## Setting up

```
chrome/    Chromium extension (Manifest V3)
firefox/   Firefox extension (Manifest V3, Firefox 140+)
server/    Optional Turbo sharing server, Dockerfile, tests and docs
tests/     Tests of the ad swap in the extension
docs/      The website (GitHub Pages)
```

- Load the `chrome` folder as an unpacked extension (`chrome://extensions`, Developer mode), or `firefox/manifest.json` as a temporary add-on (`about:debugging#/runtime/this-firefox`).
- The ad swap needs no server. The optional Turbo server is plain Node 22 with no dependencies: `TWITCH_AUTH_TOKEN=<token> node server/server.mjs` starts it, and the popup's Turbo server field takes its address (it has to be https, a tunnel works).
- `chrome/` and `firefox/` hold the same code, only the manifests differ. Change both, and check that they match:

  ```sh
  for f in background.js content.js player.js swaplib.js worker.js inject.js popup/index.html popup/install.html popup/popupjs.js popup/style.css; do cmp chrome/$f firefox/$f; done
  ```

## Before you open a pull request

- Tests pass: `node --test --test-force-exit server/*.test.mjs tests/*.test.mjs`
- The Firefox build lints clean: `npx web-ext lint --source-dir firefox`
- Both extension folders are updated and identical where they should be.
- You tried the change in a real browser if it touches the extension or the playlist handling.
- The README, `server/README.md`, `PRIVACY.md` or the website say the right thing if behaviour changed.
- No tokens, cookies or `.env` files in the diff.

## Style

- Match the code around it. No build step, no dependencies.
- Comments are one short line and say why, not what.
- Commit messages are plain and short: a subject line, and a few lines of body only when the reason isn't obvious.
- New tests are for behaviour that could plausibly break for a user, not for wiring.

## License

By contributing you agree that your work is released under the [GPL-3.0](LICENSE), like the rest of the project.
