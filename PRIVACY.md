# Privacy policy

Twitch Adblock swaps ad breaks for the live stream inside your browser. This is what leaves your browser because of that.

**Without a server (the default).** The extension talks to Twitch only. To get the ad-free stream during a break it asks Twitch's own API (`gql.twitch.tv`, `usher.ttvnw.net` and Twitch's playlist hosts) for a second, picture-by-picture session of the channel you are watching. That request carries your Twitch sign-in, which the extension reads from the `twitch.tv` cookie the way Twitch's own page does. It is sent to Twitch's API in that one request and nowhere else. The extension's author and any other party receive nothing: no channel names, no IP addresses, no login, no counters.

**With a Turbo server (optional).** If you enter the address of a Turbo sharing server in the extension, the name of the live channel you open and your IP address are sent to that server. Nothing else is sent: no Twitch login, cookies, page content, browsing history or personal details. The operator of that server receives it: if you run it, that is you; if somebody gave it to you, their policy applies. If the server is behind Cloudflare, Cloudflare can see requests and addresses on its side. The server software in this repository (`server/`) writes no logs and keeps client addresses (for rate limiting) and the list of streams it has cached in memory only, discarding them when idle, within minutes. It sends the channel name to Twitch to fetch the playlist, using the operator's own Twitch account. While a Twitch page is open (a twitch.tv tab, or a Twitch player embedded on another site) the extension checks the server's `/health` address every 30 seconds to know whether to step aside. With no Twitch page open it makes no requests to the server.

**What the extension stores.** In your browser's local extension storage: its own settings (on/off, the Turbo server address, the "support streamers" option), the ad counters shown in the popup, whether you appear to be signed in to Twitch (yes or no, never the login itself) and, only with a Turbo server, the names of up to 100 channels the Twitch page shows you are subscribed to (so they can skip the server). They never leave your browser.

**Support streamers (optional, off by default).** If you turn it on, the extension opens a small muted second Twitch player on the page. It runs in your own Twitch session and talks to Twitch directly. While it is on, Twitch's ad and tracking requests from that player are not blocked.

**Contact.** https://github.com/muleyo/VideoAdBlockForTwitch/issues
