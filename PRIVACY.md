# Privacy policy

Twitch Adblock redirects the Twitch player's stream playlist request to a playlist server. This is what leaves your browser because of that.

**What is sent.** When you open a live channel on twitch.tv, the name of that channel and your IP address are sent to the extension's server, which is `https://adblock.muleyo.dev` unless you set a different address in the extension. Nothing else is sent: no Twitch login, cookies, page content, browsing history or personal details.

**Who receives it.** The server's operator. For the default server that is the project's author, who runs it. If you set your own server, that is you, and anyone else's server is governed by its operator's policy. Cloudflare carries the traffic to the default server and can see requests and addresses on its side.

**What the server does with it.** The server software in this repository (`server/`) writes no logs. It keeps client addresses (for rate limiting) and the list of streams it has cached in memory only, and discards them when idle, within minutes. It sends the channel name to Twitch to fetch the playlist, using the operator's own Twitch account.

**What the extension stores.** Its own settings (on/off, the server address, the "support streamers" option), the ad counters shown in the popup, and the names of up to 100 channels the Twitch page shows you are subscribed to (so they can skip the server), in your browser's local extension storage. They never leave your browser.

**Other requests.** While a Twitch page is open (a twitch.tv tab, or a Twitch player embedded on another site) the extension checks the server's `/health` address every 30 seconds to know whether to step aside. With no Twitch page open it makes no requests to the server. While you watch a channel it also asks the server for `/ads/<channel>` every 4 seconds, which carries the channel name only, to count ads for the popup and to know when to show "Blocking ads...". The server's answer is a few numbers about that channel. It makes no other network requests of its own.

**Statistics on the server.** To have something to count, the server either counts the ads it replaced with the live stream, or polls one logged-out Twitch playlist for each channel that is being watched and counts the ads in it. The counters are per channel, kept in memory only, and contain nothing about viewers. They can be read by anyone who asks the server, so someone could tell that a channel is being watched through this server, but not by whom.

**Support streamers (optional, off by default).** If you turn it on, the extension opens a small muted second Twitch player on the page. It runs in your own Twitch session and talks to Twitch directly, not through the server. While it is on, Twitch's ad and tracking requests from that player are not blocked.

**Contact.** https://github.com/muleyo/VideoAdBlockForTwitch/issues
