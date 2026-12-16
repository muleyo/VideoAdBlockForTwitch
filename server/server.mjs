// Serves Twitch HLS playlists with the ad breaks replaced by the live stream's own ad-free 360p feed (picture-by-picture).
// The video segments are not proxied: playlists point at Twitch's CDN and clients fetch them directly.
//
//   TWITCH_AUTH_TOKEN=<auth-token cookie> node server/server.mjs
//
// Env (all optional; invalid numbers abort startup):
//   TWITCH_AUTH_TOKEN        auth-token cookie of a Twitch account to fetch as. Optional: without it, or once Twitch refuses it, the server fetches logged out.
//   REQUIRE_TURBO            "true": ask Twitch whether the account has Turbo and let /health return 503 when it doesn't, so the extension steps
//                            aside (for hosts that rely on a Turbo account instead of the ad swap; needs TWITCH_AUTH_TOKEN). Default false
//   ACCOUNT_CHECK_SEC        with REQUIRE_TURBO: how often the account is asked, default 600
//   PORT / HOST              listen address, default 8787 / 127.0.0.1 (the Docker image sets HOST=0.0.0.0)
//   PUBLIC_URL               base URL written into playlists, default derived from the request
//   TRUST_PROXY              "true" only when the server is reachable solely through cloudflared: client IP comes from CF-Connecting-IP
//   SUPPORTED_CODECS         default h264
//   RATE_PER_SEC             requests per second per client IP (IPv6 counted per /64), burst is 2x, default 20
//   CHANNELS_PER_IP          distinct channels one client IP may touch per minute, default 20
//   MAX_CHANNELS             channels kept in memory (least recently used is evicted), default 1000
//   UPSTREAM_MASTER_PER_SEC  token/usher requests to Twitch per second, all clients together, default 20
//   UPSTREAM_MEDIA_PER_SEC   media playlist requests to Twitch per second, all clients together, default 150
//   LIVENESS_INTERVAL_SEC    a cached stream nobody has fetched for this long gets probed; dead ones are dropped, default 60
//   LIVENESS_BATCH           most streams probed per sweep, default 100
//   NEGATIVE_TTL_SEC         how long an offline/unknown channel is remembered before Twitch is asked again, default 5
//   DIRECT_MEDIA             "true": the master lists Twitch's own media playlist URLs, so viewers poll Twitch directly and the server only
//                            serves masters (no per-viewer load, no playlist budget). Playlist URLs die with the 20 minute token, so masters
//                            are refreshed every 8 minutes and the player has to fetch a new one before its URLs expire. Default false
//   BLOCK_ADS                "false" turns the ad swap off. By default, when a playlist carries an ad, the live stream's picture-by-picture playlist
//                            (360p, no ads) is served for the length of the break instead, and the ads are counted that way. Needs proxied
//                            playlists, so DIRECT_MEDIA needs BLOCK_ADS=false. Default true
//   CLIENT_MISS_PER_SEC      requests per second one client may make that cost a request to Twitch (cache misses), burst is 2x, default 6
//   STATS                    "false" turns the ad statistics off (see /ads/<channel>), default on
//   STATS_MAX_CHANNELS       channels whose ads are counted at once, default 200
//   STATS_POLL_SEC           how often a watched channel's logged-out reference playlist is polled for ads, default 6
//   STATS_PER_SEC            requests per second to Twitch all statistics together; separate budget, playback never waits for it, default 20
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { parseMedia, hasAd, blockAds } from './adswap.mjs';

const fail = (msg) => { console.error(msg); process.exit(1); };
const num = (name, def) => {
    const v = Number(process.env[name] ?? def);
    if (!Number.isFinite(v) || v <= 0) fail(`${name} must be a positive number`);
    return v;
};

const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const TOKEN_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';
const PORT = num('PORT', 8787);
const HOST = process.env.HOST || '127.0.0.1';
const AUTH = (process.env.TWITCH_AUTH_TOKEN || '').trim();
if (AUTH && !/^[A-Za-z0-9_-]{10,200}$/.test(AUTH)) fail('TWITCH_AUTH_TOKEN has an unexpected format (expected the plain auth-token cookie value)');
const CODECS = process.env.SUPPORTED_CODECS || 'h264';
if (!/^[a-z0-9,]+$/.test(CODECS)) fail('SUPPORTED_CODECS must be a comma separated list like h264,av1');
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
if (PUBLIC_URL && !/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(PUBLIC_URL)) fail('PUBLIC_URL must look like https://example.com');
const RATE = num('RATE_PER_SEC', 20);
const CHANNELS_PER_IP = num('CHANNELS_PER_IP', 20);
const MAX_CHANNELS = num('MAX_CHANNELS', 1000);
const UPSTREAM_MASTER_RATE = num('UPSTREAM_MASTER_PER_SEC', 20);
const UPSTREAM_MEDIA_RATE = num('UPSTREAM_MEDIA_PER_SEC', 150);
const LIVENESS_INTERVAL = num('LIVENESS_INTERVAL_SEC', 60) * 1000;
const LIVENESS_BATCH = num('LIVENESS_BATCH', 100);
const NEGATIVE_TTL = num('NEGATIVE_TTL_SEC', 5) * 1000;
const REQUIRE_TURBO = process.env.REQUIRE_TURBO === 'true';
if (REQUIRE_TURBO && !process.env.TWITCH_AUTH_TOKEN) fail('REQUIRE_TURBO needs TWITCH_AUTH_TOKEN');
const ACCOUNT_CHECK_MS = num('ACCOUNT_CHECK_SEC', 600) * 1000;
const DIRECT_MEDIA = process.env.DIRECT_MEDIA === 'true';
const BLOCK_ADS = process.env.BLOCK_ADS !== 'false';
if (BLOCK_ADS && DIRECT_MEDIA) fail('the ad swap needs the server to serve the playlists: DIRECT_MEDIA needs BLOCK_ADS=false');
const STATS = process.env.STATS !== 'false';
// counters (and the "blocking" flag) exist when ads are counted from a logged-out reference session (STATS) or from the swap (BLOCK_ADS)
const TRACK = STATS || BLOCK_ADS;
const STATS_POLL = num('STATS_POLL_SEC', 6) * 1000;
const STATS_MAX = num('STATS_MAX_CHANNELS', 200);
const CLIENT_MISS_RATE = num('CLIENT_MISS_PER_SEC', 6);
const MASTER_MAX_AGE = 15 * 60 * 1000;
const MEDIA_MAX_AGE = 1500;
const IDLE_MS = 10 * 60 * 1000;
const UPSTREAM_TIMEOUT = 8000;
const MAX_RATE_KEYS = 200_000;
const deviceId = randomBytes(16).toString('hex');

const httpError = (status, message) => Object.assign(new Error(message), { status });

// Token bucket; burst is twice the rate.
function bucket(rate) {
    let tokens = rate * 2;
    let at = Date.now();
    return () => {
        const now = Date.now();
        tokens = Math.min(rate * 2, tokens + ((now - at) / 1000) * rate);
        at = now;
        if (tokens < 1) return false;
        tokens -= 1;
        return true;
    };
}

// Only Twitch hosts are ever contacted, whatever a playlist says.
const isTwitchUrl = (u) => {
    try {
        const { protocol, hostname } = new URL(u);
        return protocol === 'https:' && (hostname.endsWith('.ttvnw.net') || hostname.endsWith('.twitch.tv'));
    } catch {
        return false;
    }
};

// Global caps on requests to Twitch so a crowd of clients can't make the account look like a scraper. Token/usher
// requests (what unknown channel names cost) have their own budget so they can't starve media playlist refreshes.
const takeMaster = bucket(UPSTREAM_MASTER_RATE);
const takeMedia = bucket(UPSTREAM_MEDIA_RATE);
const takeStats = bucket(num('STATS_PER_SEC', 20));
const upstream = (url, init = {}, kind = 'master') => {
    if (!isTwitchUrl(url)) throw httpError(502, 'refusing non-Twitch URL');
    if (!(kind === 'media' ? takeMedia() : kind === 'stats' ? takeStats() : takeMaster())) throw httpError(503, 'busy');
    return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT) });
};

// Twitch puts the requester's IP into playlists (e.g. a USER-IP session-data line); never pass that on to clients.
const scrub = (text) => text.replaceAll('\u0000', '').split('\n').filter((l) => !/USER-IP/i.test(l)).join('\n');

// What Twitch says about the account (currentUser.hasTurbo), only asked with REQUIRE_TURBO. /health goes red when the account
// has no Turbo, which makes the extension step aside instead of serving viewers a playlist with ads. The playback token's own
// "turbo"/"show_ads" flags are not used: an account that plays ad-free still shows turbo=false and show_ads=true there.
const account = { adFree: true, refused: false };
async function checkAccount() {
    const headers = { 'Client-ID': CLIENT_ID, 'X-Device-Id': deviceId, Authorization: 'OAuth ' + AUTH };
    const res = await upstream('https://gql.twitch.tv/gql', { method: 'POST', headers, body: JSON.stringify({ query: '{ currentUser { hasTurbo } }' }) });
    const json = await res.json().catch(() => null);
    const user = json?.data?.currentUser;
    if (user) Object.assign(account, { adFree: user.hasTurbo === true, refused: false });
    else if (res.status === 401 || res.status === 403 || (json?.data && user === null)) Object.assign(account, { adFree: false, refused: true });
    // anything else (network trouble, Twitch errors) says nothing about the account: keep the last answer
}

// The login is a convenience, not a requirement: the ad swap works logged out. Once Twitch refuses the token (expired,
// revoked, account closed) the server carries on without it instead of failing every request.
let authOk = true;
async function requestToken(channel, { withAccount = true, kind = 'master', playerType = 'site' } = {}) {
    const body = JSON.stringify({
        operationName: 'PlaybackAccessToken',
        variables: { isLive: true, login: channel, isVod: false, vodID: '', playerType, platform: 'web' },
        extensions: { persistedQuery: { version: 1, sha256Hash: TOKEN_HASH } },
    });
    for (const useAuth of AUTH && authOk && withAccount ? [true, false] : [false]) {
        const headers = { 'Client-ID': CLIENT_ID, 'X-Device-Id': deviceId };
        if (useAuth) headers.Authorization = 'OAuth ' + AUTH;
        const res = await upstream('https://gql.twitch.tv/gql', { method: 'POST', headers, body }, kind);
        if (useAuth && (res.status === 401 || res.status === 403)) {
            authOk = false;
            await res.body?.cancel().catch(() => {});
            continue;
        }
        const json = await res.json().catch(() => null);
        return { spat: json?.data?.streamPlaybackAccessToken, json };
    }
}

// The player says which codecs it can decode (supported_codecs); 1440p is only offered as HEVC, so a fixed h264 list
// would hide it. Only these three are accepted, h264 is always kept as the fallback, so there are at most 4 variants.
const CODEC_ORDER = ['av1', 'h265', 'h264'];
function normCodecs(raw) {
    if (!raw) return CODECS;
    const want = new Set(String(raw).split(',').map((c) => c.trim().toLowerCase()));
    if (!CODEC_ORDER.some((c) => c !== 'h264' && want.has(c))) return CODECS;
    return CODEC_ORDER.filter((c) => c === 'h264' || want.has(c)).join(',');
}
// cache key: the plain channel name for the default codecs, so the common case stays as it was
const streamKey = (channel, codecs) => (codecs === CODECS ? channel : `${channel}~${codecs}`);

async function fetchMaster(channel, codecs) {
    const { spat, json } = await requestToken(channel);
    if (!spat?.value) {
        if (json?.errors || json?.error) throw httpError(502, 'access token refused');
        throw httpError(404, 'unknown channel');
    }
    // proxied playlists outlive the token (the server renews them); direct ones don't, so a master must still have some life left when it is handed out
    let expiresAt = Date.now() + (DIRECT_MEDIA ? 8 * 60_000 : MASTER_MAX_AGE);
    try {
        const exp = JSON.parse(spat.value).expires * 1000;
        if (exp) expiresAt = Math.min(expiresAt, exp - (DIRECT_MEDIA ? 5 * 60_000 : 60_000));
    } catch {}

    const usher = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8`);
    usher.search = new URLSearchParams({
        allow_source: 'true', allow_audio_only: 'true', fast_bread: 'true', p: String((Math.random() * 1e7) | 0),
        platform: 'web', player_backend: 'mediaplayer', player_type: 'site', playlist_include_framerate: 'true',
        reassignments_supported: 'true', sig: spat.signature, token: spat.value, supported_codecs: codecs, transcode_mode: 'cbr_v1',
    }).toString();
    const res = await upstream(usher);
    if (res.status === 404) throw httpError(404, 'channel offline');
    if (res.status !== 200) throw httpError(502, 'usher HTTP ' + res.status);

    // Replace every Twitch playlist URL with a numbered placeholder; the real URL stays server-side.
    const urls = [];
    const slot = (u) => {
        if (!isTwitchUrl(u)) return '';
        let i = urls.indexOf(u);
        if (i < 0) { i = urls.length; urls.push(u); }
        return `\u0000${i}\u0000`;
    };
    const body = scrub(await res.text());
    const template = body
        .split('\n')
        .map((line) => (line.startsWith('https://')
            ? slot(line.trim())
            : line.replace(/URI="(https:\/\/[^"]+)"/g, (_, u) => `URI="${slot(u)}"`)))
        .join('\n');
    // codecs per playlist index (video variants only), to tell which ones can be swapped for the 360p stream
    const variants = [];
    const rows = body.split('\n');
    rows.forEach((line, i) => {
        if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
        const idx = urls.indexOf((rows[i + 1] || '').trim());
        if (idx >= 0) variants[idx] = line.match(/CODECS="([^"]+)"/)?.[1] || '';
    });
    return { template, urls, variants, expiresAt };
}

// The live stream without ads that BLOCK_ADS swaps in: the same channel's picture-by-picture session of the account (360p).
const pbps = new Map(); // channel -> { url, expiresAt, at, text, pending, failedUntil }
async function startPbp(channel) {
    const { spat } = await requestToken(channel, { playerType: 'picture-by-picture' });
    if (!spat?.value) throw httpError(502, 'no picture-by-picture token');
    let expiresAt = Date.now() + 8 * 60_000;
    try {
        const exp = JSON.parse(spat.value).expires * 1000;
        if (exp) expiresAt = Math.min(expiresAt, exp - 60_000);
    } catch {}
    const usher = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8`);
    usher.search = new URLSearchParams({
        allow_source: 'true', fast_bread: 'true', p: String((Math.random() * 1e7) | 0), platform: 'web', player_backend: 'mediaplayer',
        player_type: 'picture-by-picture', playlist_include_framerate: 'true', reassignments_supported: 'true', sig: spat.signature,
        token: spat.value, supported_codecs: 'h264', transcode_mode: 'cbr_v1',
    }).toString();
    const res = await upstream(usher);
    if (res.status !== 200) { await res.body?.cancel().catch(() => {}); throw httpError(502, 'picture-by-picture usher ' + res.status); }
    const rows = (await res.text()).split('\n');
    let best = null;
    rows.forEach((line, i) => {
        if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
        const url = (rows[i + 1] || '').trim();
        if (!isTwitchUrl(url)) return;
        const h = Number(line.match(/RESOLUTION=\d+x(\d+)/)?.[1]) || 0;
        if (h > 0 && h <= 360 && (!best || h > best.h)) best = { h, url };
    });
    if (!best) throw httpError(502, 'no picture-by-picture variant');
    return { url: best.url, expiresAt };
}
async function getPbp(channel) {
    const now = Date.now();
    let p = pbps.get(channel);
    if (!p) {
        if (pbps.size >= MAX_CHANNELS) pbps.delete(pbps.keys().next().value);
        p = { url: null, expiresAt: 0, at: 0, text: null, pending: null, failedUntil: 0 };
        pbps.set(channel, p);
    }
    if (p.failedUntil > now) return null;
    if (p.text !== null && now - p.at < MEDIA_MAX_AGE) return p.text;
    if (!p.pending) {
        p.pending = (async () => {
            try {
                if (!p.url || Date.now() >= p.expiresAt) Object.assign(p, await startPbp(channel));
                const res = await upstream(p.url, {}, 'media');
                if (res.status !== 200) { await res.body?.cancel().catch(() => {}); p.url = null; throw httpError(502, 'picture-by-picture playlist ' + res.status); }
                p.text = scrub(await res.text());
                p.at = Date.now();
                return p.text;
            } catch {
                p.failedUntil = Date.now() + 10_000; // the ad is shown meanwhile, better than hammering Twitch
                p.text = null;
                return null;
            }
        })().finally(() => { p.pending = null; });
    }
    return p.pending;
}

// One playlist of the account's session, after BLOCK_ADS. Anything that can't be swapped goes out as Twitch sent it.
async function swapFor(e, channel, master, index, text) {
    // only plain H.264 can take the 360p stream in its place: HEVC/AV1 and audio-only players keep Twitch's playlist
    if (!/^avc1/.test(master.variants?.[index] || '')) return text;
    const site = parseMedia(text);
    let pbp = null;
    if (hasAd(site)) {
        const t = await getPbp(channel);
        if (t) pbp = parseMedia(t);
    }
    e.swap ??= {};
    const out = blockAds(e.swap, site, pbp);
    if (!out) return text;
    if (out.ads.length) countBlocked(channel, out.ads);
    return out.text;
}

// stream key (channel, plus codecs if not the default) -> { master, masterPending, media: Map(index -> { at, text, pending }), lastUsed, negative,
//              lastOk (last successful playlist fetch), checkedAt (last liveness probe), failures (inconclusive probes in a row) }
const channels = new Map();
function entryFor(channel) {
    let e = channels.get(channel);
    if (!e) {
        if (channels.size >= MAX_CHANNELS) {
            // channels that failed (offline / unknown) hold no state worth keeping, then the least recently used one goes
            for (const [name, c] of channels) if (c.negative) channels.delete(name);
            if (channels.size >= MAX_CHANNELS) {
                let oldest = null;
                for (const [name, c] of channels) if (!oldest || c.lastUsed < channels.get(oldest).lastUsed) oldest = name;
                channels.delete(oldest);
            }
        }
        e = { master: null, masterPending: null, media: new Map(), lastUsed: 0, negative: null, lastOk: 0, checkedAt: 0, failures: 0 };
        channels.set(channel, e);
    }
    e.lastUsed = Date.now();
    return e;
}

// `client` is charged for every request that has to go to Twitch, so one address can't spend the shared budgets by asking for
// things that are never cached (many channels, codec variants, playlist indexes).
async function getMaster(channel, codecs, { force = false, client = null } = {}) {
    const e = entryFor(streamKey(channel, codecs));
    if (!force && e.master && Date.now() < e.master.expiresAt) return e.master;
    // offline/unknown channels are remembered briefly so repeated polls don't each cost a Twitch request
    if (e.negative && Date.now() < e.negative.until) throw e.negative.err;
    if (!e.masterPending) {
        if (client && !client.miss()) throw httpError(429, 'slow down');
        e.masterPending = fetchMaster(channel, codecs)
            .then((m) => { e.master = m; e.negative = null; e.media.clear(); return m; })
            .catch((err) => {
                if (err.status === 404) {
                    // offline or unknown: forget the stale master so the next request starts from scratch
                    e.master = null;
                    e.media.clear();
                    e.negative = { until: Date.now() + NEGATIVE_TTL, err };
                }
                throw err;
            })
            .finally(() => { e.masterPending = null; });
    }
    return e.masterPending;
}

async function getMedia(channel, codecs, index, client = null) {
    const key = streamKey(channel, codecs);
    const e = entryFor(key);
    const hit = e.media.get(index);
    if (hit?.text !== undefined && Date.now() - hit.at < MEDIA_MAX_AGE) return hit.text;
    if (hit?.pending) return hit.pending;
    if (client && !client.miss()) throw httpError(429, 'slow down');
    const pending = (async () => {
        let master = await getMaster(channel, codecs, { client });
        if (!master.urls[index]) throw httpError(404, 'unknown playlist');
        let res = await upstream(master.urls[index], {}, 'media');
        if (res.status !== 200) {
            // the session token may have expired early; get a fresh master once
            master = await getMaster(channel, codecs, { force: true, client });
            if (!master.urls[index]) throw httpError(404, 'unknown playlist');
            res = await upstream(master.urls[index], {}, 'media');
        }
        if (res.status !== 200) throw httpError(res.status === 404 ? 404 : 502, 'playlist HTTP ' + res.status);
        let text = scrub(await res.text());
        if (BLOCK_ADS) text = await swapFor(e, channel, master, index, text);
        // a master refresh while this was in flight may have renumbered the variants; don't cache across that
        if (e.master === master) e.media.set(index, { at: Date.now(), text });
        e.lastOk = Date.now();
        e.failures = 0;
        if (/#EXT-X-ENDLIST/.test(text)) drop(key, e);
        return text;
    })();
    e.media.set(index, { at: hit?.at ?? 0, text: hit?.text, pending });
    try {
        return await pending;
    } catch (err) {
        e.media.delete(index);
        throw err;
    }
}

// Ad statistics. The account's playlists have no ads, so nothing can be counted there. Instead, for every channel somebody
// watches, one logged-out playlist session is polled (lowest quality, playlist only, no segments) and the ads it carries are
// counted: ads a regular viewer would have had. Counters live in memory, per channel, nothing about viewers is kept.
// The first session of a channel also sees its preroll; later viewers' prerolls are not counted. Twitch sees one extra
// logged-out viewer per watched channel. The extension adds the numbers up locally while its user watches the channel.
const REF_IDLE = 90_000;
const REF_COOLDOWN = 30_000;
const refs = new Map(); // channel -> { n, s, seen, startedAt, lastUsed, at (last poll), url, urlExpires, busy, cooldownUntil }
// ads covered by the swap, counted once each; lastSwap tells the extension that the 360p stream is on
function countBlocked(channel, ads) {
    const r = refs.get(channel);
    if (!r) return;
    r.lastSwap = Date.now();
    for (const a of ads) {
        if (!a.id || r.seen.has(a.id)) continue;
        r.seen.add(a.id);
        if (r.seen.size > 500) r.seen.delete(r.seen.values().next().value);
        r.n += 1;
        r.s += a.dur;
    }
}
function touchRef(channel) {
    if (!TRACK) return null;
    let r = refs.get(channel);
    if (!r) {
        // full: idle ones leave by themselves within REF_IDLE; until then new channels just aren't counted
        if (refs.size >= STATS_MAX) return null;
        r = { n: 0, s: 0, seen: new Set(), startedAt: Date.now(), lastUsed: 0, at: 0, url: null, urlExpires: 0, busy: false, cooldownUntil: 0 };
        refs.set(channel, r);
    }
    r.lastUsed = Date.now();
    return r;
}
async function startRef(channel, r) {
    const { spat } = await requestToken(channel, { withAccount: false, kind: 'stats' });
    if (!spat?.value) throw httpError(404, 'no token');
    let expires = Date.now() + 10 * 60_000;
    try { expires = Math.min(expires, JSON.parse(spat.value).expires * 1000 - 60_000); } catch {}
    const usher = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8`);
    usher.search = new URLSearchParams({
        allow_source: 'true', fast_bread: 'true', p: String((Math.random() * 1e7) | 0), platform: 'web', player_backend: 'mediaplayer',
        player_type: 'site', playlist_include_framerate: 'true', reassignments_supported: 'true', sig: spat.signature, token: spat.value,
        supported_codecs: 'h264', transcode_mode: 'cbr_v1',
    }).toString();
    const res = await upstream(usher, {}, 'stats');
    if (res.status !== 200) { await res.body?.cancel().catch(() => {}); throw httpError(res.status === 404 ? 404 : 502, 'usher ' + res.status); }
    const urls = (await res.text()).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('https://') && isTwitchUrl(l));
    if (!urls.length) throw httpError(502, 'no variants');
    r.url = urls[urls.length - 1]; // lowest quality
    r.urlExpires = expires;
}
async function pollRef(channel, r) {
    r.busy = true;
    r.at = Date.now();
    try {
        if (!r.url || Date.now() >= r.urlExpires) await startRef(channel, r);
        const res = await upstream(r.url, {}, 'stats');
        if (res.status !== 200) {
            await res.body?.cancel().catch(() => {});
            r.url = null; // expired session or ended stream: start over, after a pause if the channel is gone
            if (res.status === 404 || res.status === 410) r.cooldownUntil = Date.now() + REF_COOLDOWN;
            return;
        }
        for (const line of (await res.text()).split('\n')) {
            if (!line.startsWith('#EXT-X-DATERANGE:') || !line.includes('CLASS="twitch-stitched-ad"')) continue;
            const id = line.match(/ID="([^"]+)"/)?.[1];
            if (!id || r.seen.has(id)) continue;
            r.seen.add(id);
            if (r.seen.size > 500) r.seen.delete(r.seen.values().next().value);
            r.n += 1;
            r.s += Number(line.match(/DURATION=([\d.]+)/)?.[1]) || 0;
        }
    } catch (err) {
        if (err.status === 404) r.cooldownUntil = Date.now() + REF_COOLDOWN;
        r.url = null;
    } finally {
        r.busy = false;
    }
}
// with BLOCK_ADS the swap is what counts the ads, no logged-out reference session is needed
if (STATS && !BLOCK_ADS) {
    setInterval(() => {
        const now = Date.now();
        for (const [channel, r] of refs) {
            if (now - r.lastUsed > REF_IDLE) { refs.delete(channel); continue; }
            if (!r.busy && now >= r.cooldownUntil && now - r.at >= STATS_POLL) pollRef(channel, r);
        }
    }, 1000).unref();
}

// Per-client limits. Clients are keyed by IPv4 address or IPv6 /64.
function rateKey(ip) {
    if (ip.length > 45) return 'invalid';
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return mapped[1];
    if (!ip.includes(':')) return ip;
    const [head, tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
    return groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
// Only CF-Connecting-IP, set by Cloudflare; X-Forwarded-For's first entry is client-controlled. Only trust it when
// the server is reachable solely through the tunnel.
const clientKey = (req) => rateKey((TRUST_PROXY ? String(req.headers['cf-connecting-ip'] || '') : '') || req.socket.remoteAddress || 'unknown');

const clients = new Map(); // key -> { tokens, at, winStart, chans: Set }
function clientFor(key) {
    let c = clients.get(key);
    if (!c) {
        if (clients.size >= MAX_RATE_KEYS) {
            // drop the oldest entries (Map keeps insertion order) instead of resetting everyone at once
            let n = MAX_RATE_KEYS / 10;
            for (const k of clients.keys()) { clients.delete(k); if (--n <= 0) break; }
        }
        c = { tokens: RATE * 2, at: Date.now(), winStart: Date.now(), chans: new Set(), miss: bucket(CLIENT_MISS_RATE) };
        clients.set(key, c);
    }
    return c;
}
function allow(c) {
    const now = Date.now();
    c.tokens = Math.min(RATE * 2, c.tokens + ((now - c.at) / 1000) * RATE);
    c.at = now;
    if (c.tokens < 1) return false;
    c.tokens -= 1;
    return true;
}
function allowChannel(c, channel) {
    const now = Date.now();
    if (now - c.winStart > 60_000) { c.winStart = now; c.chans.clear(); }
    if (c.chans.has(channel)) return true;
    if (c.chans.size >= CHANNELS_PER_IP) return false;
    c.chans.add(channel);
    return true;
}

// Must stay open: the extension redirects the player's request here, and a cross-origin redirect makes the browser
// send "Origin: null", so no origin allow-list can work. No cookies or credentials are involved.
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

// connectionsCheckingInterval: Node only enforces the header/request timeouts when this sweep runs (30 s by default)
const server = http.createServer({ connectionsCheckingInterval: 2000 }, async (req, res) => {
    const [path, query = ''] = (req.url || '').split('?');
    const send = (status, body, type = 'text/plain') => {
        res.writeHead(status, { ...CORS, 'Content-Type': type, 'Cache-Control': 'no-store' });
        res.end(body);
    };
    if (req.method === 'OPTIONS') return send(204, '');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'method not allowed');
    if (path === '/health') return REQUIRE_TURBO && !account.adFree ? send(503, 'unhealthy') : send(200, 'ok');
    const client = clientFor(clientKey(req));
    if (!allow(client)) return send(429, 'slow down');
    try {
        let m = path.match(/^\/master\/([a-z0-9_]{1,25})\.m3u8$/i);
        if (m) {
            const channel = m[1].toLowerCase();
            const codecs = normCodecs(new URLSearchParams(query).get('codecs'));
            if (!allowChannel(client, streamKey(channel, codecs))) return send(429, 'too many channels');
            const master = await getMaster(channel, codecs, { client });
            touchRef(channel);
            if (DIRECT_MEDIA) {
                // already checked to be https Twitch URLs when the master was built
                return send(200, master.template.replace(/\u0000(\d+)\u0000/g, (_, i) => master.urls[Number(i)]), 'application/vnd.apple.mpegurl');
            }
            const host = String(req.headers.host || '');
            if (!PUBLIC_URL && !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) throw httpError(400, 'bad host');
            const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
            const base = PUBLIC_URL || `${proto}://${host}`;
            const suffix = codecs === CODECS ? '' : `?codecs=${codecs}`;
            const text = master.template.replace(/\u0000(\d+)\u0000/g, (_, i) => `${base}/media/${channel}/${i}.m3u8${suffix}`);
            return send(200, text, 'application/vnd.apple.mpegurl');
        }
        m = path.match(/^\/media\/([a-z0-9_]{1,25})\/(\d{1,3})\.m3u8$/i);
        if (m) {
            const channel = m[1].toLowerCase();
            const codecs = normCodecs(new URLSearchParams(query).get('codecs'));
            if (!allowChannel(client, streamKey(channel, codecs))) return send(429, 'too many channels');
            const text = await getMedia(channel, codecs, Number(m[2]), client);
            touchRef(channel);
            return send(200, text, 'application/vnd.apple.mpegurl');
        }
        // { n: ads seen, s: ad seconds, age: ms since counting started for this channel }
        m = path.match(/^\/ads\/([a-z0-9_]{1,25})$/i);
        if (m && TRACK) {
            const channel = m[1].toLowerCase();
            if (!allowChannel(client, channel)) return send(429, 'too many channels');
            const r = refs.get(channel);
            if (!r) return send(200, JSON.stringify({ n: 0, s: 0, age: 0, blocking: false }), 'application/json');
            r.lastUsed = Date.now(); // with DIRECT_MEDIA the extension's polling is the only sign that someone is still watching
            const blocking = !!r.lastSwap && Date.now() - r.lastSwap < 6000;
            return send(200, JSON.stringify({ n: r.n, s: Math.round(r.s), age: Date.now() - r.startedAt, blocking }), 'application/json');
        }
        return send(404, 'not found');
    } catch (err) {
        return send(err.status || 502, err.status ? err.message : 'upstream error');
    }
});

// Liveness: a cached stream that nobody has fetched lately is probed with one playlist request. Ended streams (404/410,
// ENDLIST, expired token) are dropped; the next viewer request caches them again. Streams that viewers are polling are
// alive by definition and are skipped. Inconclusive probes (5xx, timeouts) drop a stream after three in a row.
function drop(name, e) {
    if (channels.get(name) === e) channels.delete(name);
}
async function probe(name, e) {
    const master = e.master;
    if (!master) return;
    let res;
    try {
        res = await upstream(master.urls[0], {}, 'media');
    } catch (err) {
        if (err.status === 503) return; // our own request budget ran out, says nothing about the stream
        if (++e.failures >= 3) drop(name, e);
        return;
    }
    e.checkedAt = Date.now();
    if (res.status === 200) {
        if (/#EXT-X-ENDLIST/.test(await res.text())) return drop(name, e);
        e.failures = 0;
        return;
    }
    await res.body?.cancel().catch(() => {});
    if (res.status === 404 || res.status === 410) return drop(name, e);
    if (res.status === 401 || res.status === 403) return drop(name, e);
    if (++e.failures >= 3) drop(name, e);
}
let probing = false;
setInterval(async () => {
    if (probing) return;
    probing = true;
    try {
        const now = Date.now();
        const last = (e) => Math.max(e.lastOk, e.checkedAt);
        const due = [...channels]
            .filter(([, e]) => e.master && !e.masterPending && now - last(e) >= LIVENESS_INTERVAL)
            .sort((a, b) => last(a[1]) - last(b[1]))
            .slice(0, LIVENESS_BATCH);
        await Promise.all(due.map(([name, e]) => probe(name, e)));
    } finally {
        probing = false;
    }
}, Math.max(500, LIVENESS_INTERVAL / 4)).unref();

setInterval(() => {
    const now = Date.now();
    for (const [name, e] of channels) {
        if (now - e.lastUsed > IDLE_MS || (!e.master && !e.masterPending && (!e.negative || now >= e.negative.until))) channels.delete(name);
    }
    for (const [key, c] of clients) if (now - c.at > 60_000) clients.delete(key);
}, 60_000).unref();

if (REQUIRE_TURBO) {
    const check = () => checkAccount().catch(() => {});
    await check();
    // startup configuration checks only, nothing about viewers
    if (account.refused) fail('TWITCH_AUTH_TOKEN was refused by Twitch (invalid or expired)');
    if (!account.adFree) console.error('warning: Twitch says the account has no Turbo, /health will report unhealthy');
    setInterval(check, ACCOUNT_CHECK_MS).unref();
}

server.headersTimeout = 10_000;
server.requestTimeout = 10_000;
server.keepAliveTimeout = 5_000;

// Keep serving; the server writes no logs at all.
process.on('unhandledRejection', () => {});
for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 3000).unref();
    });
}

server.listen(PORT, HOST);
