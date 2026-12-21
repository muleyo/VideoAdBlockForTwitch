// Runs inside the player's web worker (inject.js stringifies it into the worker's source; the tests call it with a fake scope).
// The worker fetches every playlist. When one carries an ad, the same stream's ad-free 360p playlist is fetched from Twitch with
// a picture-by-picture session of the viewer's own login and swapped in (swaplib.js); the player never sees the ad.
// Twitch only keeps that kind of session free of ads for signed-in viewers: signed out, the ad plays as it would without the extension.
function ttvAdblockWorkerHook(scope, lib, cfg) {
    'use strict';
    const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
    const TOKEN_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';
    const PBP_MAX_AGE = 1500; // the live stream's playlist is shared between polls this close together
    const FAIL_BACKOFF = 10_000;
    const VIDEO = /^(avc1|hev1|hvc1|av01)/;
    const MAX_TRACKED = 40;

    const realFetch = scope.fetch.bind(scope);
    const bc = new scope.BroadcastChannel(cfg.channel);
    let enabled = cfg.enabled !== false;
    let auth = typeof cfg.auth === 'string' ? cfg.auth : '';
    bc.onmessage = (e) => {
        if (!e.data || e.data.k !== 'cfg') return;
        enabled = e.data.enabled !== false;
        if (typeof e.data.auth === 'string') auth = e.data.auth;
    };
    const deviceId = Array.from(scope.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

    const variants = new Map(); // media playlist url -> { channel, index, video }
    const states = new Map(); // channel#quality -> the swap's state (numbering, URLs already sent)
    const pbps = new Map(); // channel -> the ad-free session
    const counted = new Map(); // channel -> ids of the ads already reported
    const lastBreak = new Map(); // channel -> time of the last swap without a break marker
    let lastChannel = null;

    // localStorage 'ttv-adblock-debug' = 1 reports what the hook does, for bug reports
    const dbg = (m) => { if (cfg.debug) bc.postMessage({ k: 'dbg', m }); };
    const capped = (map) => { while (map.size > MAX_TRACKED) map.delete(map.keys().next().value); };

    // a master playlist tells which media playlist is which quality (the swap keeps its state per quality)
    function noteMaster(url, text) {
        const channel = (url.match(/\/(?:hls|master)\/([A-Za-z0-9_]+)\.m3u8/) || [])[1];
        if (!channel) return;
        lastChannel = channel.toLowerCase();
        const rows = text.split('\n');
        let index = 0;
        rows.forEach((line, i) => {
            if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
            const u = (rows[i + 1] || '').trim();
            if (u) variants.set(u, { channel: lastChannel, index, video: VIDEO.test((line.match(/CODECS="([^"]+)"/) || [])[1] || '') });
            index++;
        });
        while (variants.size > 80) variants.delete(variants.keys().next().value);
    }

    async function startSession(channel) {
        const type = 'picture-by-picture';
        const body = JSON.stringify({
            operationName: 'PlaybackAccessToken',
            variables: { isLive: true, login: channel, isVod: false, vodID: '', playerType: type, platform: 'web' },
            extensions: { persistedQuery: { version: 1, sha256Hash: TOKEN_HASH } },
        });
        // the viewer's login goes to Twitch's own API in this one request, nowhere else; no cookies ride along
        const res = await realFetch('https://gql.twitch.tv/gql', {
            method: 'POST', headers: { 'Client-ID': CLIENT_ID, 'X-Device-Id': deviceId, Authorization: 'OAuth ' + auth }, body, credentials: 'omit', cache: 'no-store',
        });
        const json = await res.json();
        const spat = json && json.data && json.data.streamPlaybackAccessToken;
        if (!spat || !spat.value) throw new Error('no token');
        let expiresAt = Date.now() + 8 * 60_000;
        try {
            const exp = JSON.parse(spat.value).expires * 1000;
            if (exp) expiresAt = Math.min(expiresAt, exp - 60_000);
        } catch {}
        const usher = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8`);
        // ttvpbp: the extension's own marker, so its redirect to a Turbo server (if one is set) leaves this request alone
        usher.search = new URLSearchParams({
            allow_source: 'true', fast_bread: 'true', p: String((Math.random() * 1e7) | 0), platform: 'web', player_backend: 'mediaplayer',
            player_type: type, playlist_include_framerate: 'true', reassignments_supported: 'true', sig: spat.signature,
            token: spat.value, supported_codecs: 'h264', transcode_mode: 'cbr_v1', ttvpbp: '1',
        }).toString();
        const master = await realFetch(usher.href, { credentials: 'omit', cache: 'no-store' });
        if (!master.ok) throw new Error('usher ' + master.status);
        const rows = (await master.text()).split('\n');
        let best = null;
        let lowest = null;
        rows.forEach((line, i) => {
            if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
            const u = (rows[i + 1] || '').trim();
            const h = Number((line.match(/RESOLUTION=\d+x(\d+)/) || [])[1]) || 0;
            if (!u.startsWith('https://') || !h) return;
            if (h <= 360 && (!best || h > best.h)) best = { h, u };
            if (!lowest || h < lowest.h) lowest = { h, u };
        });
        const pick = best || lowest;
        if (!pick) throw new Error('no variant');
        return { url: pick.u, expiresAt };
    }

    // The playlist of the live stream without ads, or null (the ad stays this time, never worse than without the extension)
    function getPbp(channel) {
        if (!auth) { dbg('not signed in to Twitch: no ad-free stream to swap in'); return Promise.resolve(null); }
        const now = Date.now();
        let p = pbps.get(channel);
        if (!p) { p = { url: null, expiresAt: 0, at: 0, text: null, pending: null, failedUntil: 0 }; pbps.set(channel, p); capped(pbps); }
        if (p.failedUntil > now) return Promise.resolve(null);
        if (p.text !== null && now - p.at < PBP_MAX_AGE) return Promise.resolve(p.text);
        if (!p.pending) {
            p.pending = (async () => {
                try {
                    if (!p.url || Date.now() >= p.expiresAt) Object.assign(p, await startSession(channel));
                    const res = await realFetch(p.url, { credentials: 'omit', cache: 'no-store' });
                    if (!res.ok) { p.url = null; throw new Error('playlist ' + res.status); }
                    const text = lib.dropMaf(await res.text());
                    // Twitch changed who gets ads in this kind of session: nothing to swap in
                    if (lib.hasAd(lib.parseMedia(text))) { p.url = null; throw new Error('the picture-by-picture stream shows ads too'); }
                    p.text = text;
                    p.at = Date.now();
                    return text;
                } catch (err) {
                    dbg('ad-free session failed: ' + (err && err.message));
                    p.failedUntil = Date.now() + FAIL_BACKOFF;
                    p.text = null;
                    return null;
                } finally {
                    p.pending = null;
                }
            })();
        }
        return p.pending;
    }

    // tells the page: the swap is on (banner), and how many new ads it covered (statistics)
    function report(channel, out) {
        let ads = out.ads;
        if (!ads.length) {
            // no break marker: one ad per stretch, a pause of 15 s ends it
            const last = lastBreak.get(channel) || 0;
            lastBreak.set(channel, Date.now());
            if (Date.now() - last > 15_000) ads = [{ id: 'm' + Date.now(), dur: out.adSecs }];
        }
        let seen = counted.get(channel);
        if (!seen) { seen = new Set(); counted.set(channel, seen); capped(counted); }
        let n = 0;
        let s = 0;
        for (const a of ads) {
            if (seen.has(a.id)) continue;
            seen.add(a.id);
            n++;
            s += a.dur;
        }
        if (seen.size > 100) seen.clear();
        bc.postMessage({ k: 'block', channel, n, s });
    }

    async function mediaPlaylist(url, raw) {
        const text = lib.dropMaf(raw);
        const v = variants.get(url) || { channel: lastChannel, index: -1, video: true };
        // audio-only has no picture to replace
        if (!v.channel || !v.video) return text;
        const site = lib.parseMedia(text);
        let pbp = null;
        if (lib.hasAd(site)) {
            const t = await getPbp(v.channel);
            if (t) pbp = lib.parseMedia(t);
            dbg(`ad in ${v.channel}#${v.index}: ${site.segments.length} segments, seq ${site.mediaSeq}, live stream ${pbp ? pbp.segments.length + ' segments' : 'unavailable'}`);
        }
        const key = v.channel + '#' + (v.index >= 0 ? v.index : url.split('?')[0]);
        let state = states.get(key);
        if (!state) { state = {}; states.set(key, state); capped(states); }
        const out = lib.blockAds(state, site, pbp);
        if (lib.hasAd(site)) dbg(out ? `swapped: ${out.swapped}, ${out.ads.length} marked ads` : 'left as it is');
        if (!out) return text;
        if (out.swapped) report(v.channel, out);
        return out.text;
    }

    scope.fetch = async function (input, init) {
        const res = await realFetch(input, init);
        if (!res.ok) return res;
        try {
            const url = typeof input === 'string' ? input : (input && input.url) || String(input);
            if (!/\.m3u8(?:[?#]|$)/.test(url)) return res;
            const text = await res.clone().text();
            if (!text.startsWith('#EXTM3U')) return res;
            // masters are noted even while switched off, so switching on mid-stream finds its qualities
            if (text.includes('#EXT-X-STREAM-INF')) { noteMaster(url, text); return res; }
            if (!enabled) return res;
            const out = await mediaPlaylist(url, text);
            if (out === text) return res;
            const swapped = new Response(out, { status: 200, headers: { 'content-type': res.headers.get('content-type') || 'application/vnd.apple.mpegurl' } });
            try { Object.defineProperty(swapped, 'url', { value: res.url }); } catch {}
            return swapped;
        } catch {
            return res;
        }
    };
}
if (typeof module !== 'undefined') module.exports = ttvAdblockWorkerHook;
