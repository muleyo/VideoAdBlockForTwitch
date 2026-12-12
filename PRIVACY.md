# Privacy policy

Twitch Adblock redirects the Twitch player's stream playlist request to a playlist server. This is what leaves your browser because of that.

**What is sent.** When you open a live channel on twitch.tv, the name of that channel and your IP address are sent to the extension's server, which is `https://adblock.muleyo.dev` unless you set a different address in the extension. Nothing else is sent: no Twitch login, cookies, page content, browsing history or personal details.

**Who receives it.** The server's operator. For the default server that is the project's author, who runs it. If you set your own server, that is you, and anyone else's server is governed by its operator's policy. Cloudflare carries the traffic to the default server and can see requests and addresses on its side.

**What the server does with it.** The server software in this repository (`server/`) writes no logs. It keeps client addresses (for rate limiting) and the list of streams it has cached in memory only, and discards them when idle, within minutes. It sends the channel name to Twitch to fetch the playlist, using the operator's own Twitch account.

**What the extension stores.** Only its own settings (on/off and the server address), in your browser's local extension storage. They never leave your browser.

**Other requests.** The extension checks the server's `/health` address every 30 seconds to know whether to step aside. It makes no other network requests of its own.

**Contact.** https://github.com/muleyo/VideoAdBlockForTwitch/issues
