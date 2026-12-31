// Runs in the page itself (manifest: world MAIN, before any of Twitch's scripts). The player fetches its playlists inside a web
// worker, out of reach of the extension's other scripts, so the worker's source gets a prelude that wraps its fetch (worker.js).
(function () {
    'use strict';
    // the extension's own small ad player has to see the ads
    if (window.name === 'ttv-adblock-support') return;
    if (typeof ttvAdblockSwapLib !== 'function' || typeof ttvAdblockWorkerHook !== 'function') return;

    const CHANNEL = 'ttv-adblock';
    // every Twitch tab hears the channel: what a worker says is only for the page it belongs to
    const page = crypto.randomUUID();
    let enabled = true;
    let bus;
    try {
        bus = new BroadcastChannel(CHANNEL);
        bus.onmessage = (e) => {
            const m = e.data;
            if (!m) return;
            // the extension's other scripts tell the page when the switch in the popup changes
            if (m.k === 'cfg') enabled = m.enabled !== false;
            else if (m.page !== page) return;
            else if (m.k === 'loaded?') bus.postMessage({ k: 'loaded', page, s: loaded(player()) });
            else if (m.k === 'recording') clearTimeout(catching);
            else if (m.k === 'live') { clearTimeout(catching); catching = setTimeout(catchUp, SETTLE_MS, 0); }
            else if (m.k === 'ad') veil(m.channel, m.going);
            else if (m.k === 'adover') adEnd = edge(player());
        };
    } catch {
        return;
    }

    ttvAdblockSwapLib().followCodec(window);

    // Streamers can keep banned viewers from watching. Twitch goes by the login there: signed out, everybody gets the stream.
    const GQL = 'https://gql.twitch.tv/gql';
    const BANNED = 'CHANNEL_RESTRICTED_BANNED_USER';
    const tokenOf = (answer) => answer?.data?.streamPlaybackAccessToken;
    const refused = (answer) => tokenOf(answer)?.authorization?.forbiddenReasonCode === BANNED;
    const realFetch = window.fetch;
    window.fetch = function (input, init) {
        const run = realFetch.apply(this, arguments);
        const body = init?.body;
        if (typeof body !== 'string' || !body.includes('PlaybackAccessToken') || !String(input).startsWith(GQL)) return run;
        return run.then((res) => withoutLogin(res, body));
    };
    async function withoutLogin(res, body) {
        try {
            const got = await res.clone().json();
            const answers = [].concat(got);
            const asks = [].concat(JSON.parse(body)).filter((ask, i) => refused(answers[i]));
            if (!enabled || !asks.length) return res;
            const again = await realFetch(GQL, { method: 'POST', credentials: 'omit', headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko' }, body: JSON.stringify(asks) });
            const open = await again.json();
            const out = answers.map((answer) => {
                const other = refused(answer) ? open.shift() : null;
                return tokenOf(other) ? other : answer;
            });
            return new Response(JSON.stringify(Array.isArray(got) ? out : out[0]), { status: res.status, headers: { 'content-type': 'application/json' } });
        } catch {
            return res;
        }
    }

    const player = () => [...document.querySelectorAll('video')].reduce((a, b) => (a && a.clientWidth >= b.clientWidth ? a : b), null);
    const edge = (v) => (v && v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0);
    const loaded = (v) => (v && v.buffered.length ? edge(v) - v.currentTime : null);

    // After the recording: skip ahead in the buffer. Not by restarting the player, that can leave sound and picture apart.
    const SETTLE_MS = 4000; // the first live segments are loaded by then
    // seconds to leave loaded: the player looks for more after up to 7 s when it has a lot, after up to 4 s when it has less
    const KEEP = [9, 6];
    let catching = 0;
    function catchUp(step) {
        // Firefox stands still for seconds after a jump in a hidden tab, so that waits until the tab is shown
        if (document.hidden) { catching = setTimeout(catchUp, 1000, step); return; }
        const video = player();
        const over = loaded(video) - KEEP[step];
        if (over > 2 && !video.paused) {
            // the player takes a jump that is not its own for the viewer's, and may drop all it has loaded over it
            document.addEventListener('seeking', (e) => e.stopPropagation(), { capture: true, once: true });
            video.currentTime += over;
        }
        if (step + 1 < KEEP.length) catching = setTimeout(catchUp, 2 * SETTLE_MS, step + 1);
    }

    // An ad that nothing could replace plays on under a still of the stream, muted: a player that gets nothing at all breaks.
    const AD_LABEL = '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]';
    const AD_GONE_MS = 15_000; // no word of the ad for this long: it is over, the player asks every 7 s at least
    let still = null;
    let adAt = 0;
    let adEnd = 0; // where in the buffer the stream goes on
    let place = '';
    let ticks = 0;
    let unmute = null;
    function lift() {
        clearInterval(ticks);
        ticks = 0;
        still?.remove();
        still = null;
        if (unmute) unmute.muted = false;
        unmute = null;
    }
    function veil(channel, going) {
        adAt = Date.now();
        adEnd = Infinity;
        if (ticks && place === location.pathname) return;
        lift();
        place = location.pathname;
        let from = going ? 0 : edge(player()); // a new ad follows what is loaded already
        let was = 0;
        let seen = false;
        ticks = setInterval(() => {
            const video = player();
            const at = video ? video.currentTime : 0;
            if (at < was - 1) from = 0; // another stream, it counts from the start
            was = at;
            const label = !!document.querySelector(AD_LABEL);
            seen ||= label;
            // Twitch's own label goes away on time, but after a recording it does not come at all
            const over = adEnd < Infinity && (seen ? !label || at >= adEnd + 4 : at >= adEnd);
            if (!video || !enabled || over || place !== location.pathname || Date.now() - adAt > AD_GONE_MS) { lift(); return; }
            if (!still) {
                still = document.createElement('canvas');
                // Twitch's current preview of the stream, seen while there is no picture of our own to show
                const preview = `https://static-cdn.jtvnw.net/previews-ttv/live_user_${encodeURIComponent(channel)}-1280x720.jpg?t=${Date.now()}`;
                still.style.cssText = `position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000 url("${preview}") center/contain no-repeat;pointer-events:none;`;
            }
            if (at < from) {
                still.width = video.videoWidth;
                still.height = video.videoHeight;
                still.getContext('2d').drawImage(video, 0, 0);
                return;
            }
            if (still.previousSibling !== video) video.after(still);
            if (!video.muted) { video.muted = true; unmute = video; }
        }, 150);
    }

    // the viewer's own login, read the way Twitch's page reads it; the hook sends it to Twitch's API and nowhere else
    const authToken = () => {
        try {
            const m = document.cookie.match(/(?:^|;\s*)auth-token=([^;]*)/);
            const v = m ? decodeURIComponent(m[1]) : '';
            return /^[A-Za-z0-9_-]{10,200}$/.test(v) ? v : '';
        } catch {
            return '';
        }
    };

    const NativeWorker = window.Worker;
    window.Worker = class Worker extends NativeWorker {
        constructor(url, options) {
            let target = url;
            try {
                const href = String(url);
                if (href.startsWith('blob:') && !(options && options.type === 'module')) {
                    // the player's worker is a one-line blob that imports Twitch's player code
                    const xhr = new XMLHttpRequest();
                    xhr.open('GET', href, false);
                    xhr.send();
                    const source = xhr.responseText;
                    if (xhr.status === 200 && source.length < 5000 && /importScripts\s*\(/.test(source)) {
                        const prelude = '(' + ttvAdblockWorkerHook + ')(self,(' + ttvAdblockSwapLib + ')(),' + JSON.stringify({ channel: CHANNEL, page, enabled, auth: authToken(), debug: localStorage.getItem('ttv-adblock-debug') === '1' }) + ');\n';
                        target = URL.createObjectURL(new Blob([prelude, source], { type: 'text/javascript' }));
                    }
                }
            } catch {}
            super(target, options);
        }
    };
})();
