// Shares a Twitch Turbo account: serves Twitch HLS playlists fetched as that account, so they come without ads.
// The video segments are not proxied: playlists point at Twitch's CDN and clients fetch them directly.
//
//   TWITCH_AUTH_TOKEN=<auth-token cookie> node server/server.mjs
//
// Env:
//   TWITCH_AUTH_TOKEN  required: auth-token cookie of a Twitch account with Turbo. /health returns 503 unless Twitch really serves that
//                      account ad-free streams (checked every 10 minutes), and playlist requests fail once Twitch refuses the token
//   PUBLIC_URL         base URL written into playlists, default derived from the request
//   TRUST_PROXY        "true" only when the server is reachable solely through cloudflared: client IP comes from CF-Connecting-IP
//   PORT / HOST        listen address, default 8787 / 127.0.0.1 (the Docker image sets HOST=0.0.0.0)
import http from 'node:http';
import { randomBytes } from 'node:crypto';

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
if (!AUTH) fail('TWITCH_AUTH_TOKEN is required: set it to the auth-token cookie of a Twitch account with Turbo');
if (!/^[A-Za-z0-9_-]{10,200}$/.test(AUTH)) fail('TWITCH_AUTH_TOKEN has an unexpected format (expected the plain auth-token cookie value)');
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
if (PUBLIC_URL && !/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(PUBLIC_URL)) fail('PUBLIC_URL must look like https://example.com');

// Everything else is fixed. The tests shorten some of these through globalThis.ADBLOCK_TUNING (the same names, in the units below).
const T = {
    ratePerSec: 20, channelsPerIp: 20, maxChannels: 1000, masterPerSec: 20, mediaPerSec: 150, clientMissPerSec: 6,
    livenessSec: 60, livenessBatch: 100, negativeSec: 5, accountCheckSec: 600,
    ...globalThis.ADBLOCK_TUNING,
};
const CODECS = 'h264';
const RATE = T.ratePerSec;
const CHANNELS_PER_IP = T.channelsPerIp;
const MAX_CHANNELS = T.maxChannels;
const UPSTREAM_MASTER_RATE = T.masterPerSec;
const UPSTREAM_MEDIA_RATE = T.mediaPerSec;
const LIVENESS_INTERVAL = T.livenessSec * 1000;
const LIVENESS_BATCH = T.livenessBatch;
const NEGATIVE_TTL = T.negativeSec * 1000;
const ACCOUNT_CHECK_MS = T.accountCheckSec * 1000;
const CLIENT_MISS_RATE = T.clientMissPerSec;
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
const upstream = (url, init = {}, kind = 'master') => {
    // the last line of defence for every request to Twitch: parsed once, checked here, and the parsed form is what gets fetched
    let target;
    try { target = new URL(url); } catch { throw httpError(502, 'refusing non-Twitch URL'); }
    if (target.protocol !== 'https:' || !(target.hostname.endsWith('.ttvnw.net') || target.hostname.endsWith('.twitch.tv'))) throw httpError(502, 'refusing non-Twitch URL');
    if (!(kind === 'media' ? takeMedia() : takeMaster())) throw httpError(503, 'busy');
    return fetch(target.href, { ...init, redirect: 'error', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT) });
};

// Twitch puts the requester's IP into playlists (e.g. a USER-IP session-data line); never pass that on to clients.
// Client-side ad breaks ("twitch-maf-ad", the player fetches the ad itself, the segments stay live) are dropped too: the
// player would pause the stream for the whole break, and it is the account's ad token that would be handed to every viewer.
const scrub = (text) => text.replaceAll('\u0000', '').split('\n').filter((l) => !/USER-IP/i.test(l) && !/^#EXT-X-DATERANGE:.*CLASS="twitch-maf-ad"/.test(l)).join('\n');

// What Twitch says about the account: a playback token for a channel (any channel will do) carries turbo / show_ads / hide_ads
// for the account it was requested as. /health goes red unless the account really gets ad-free streams, which makes the
// extension step aside instead of serving viewers a playlist with ads. `refused`: Twitch rejected the token itself.
const account = { adFree: false, refused: false, known: false };
async function tokenRequest(channel, kind) {
    const body = JSON.stringify({
        operationName: 'PlaybackAccessToken',
        variables: { isLive: true, login: channel, isVod: false, vodID: '', playerType: 'site', platform: 'web' },
        extensions: { persistedQuery: { version: 1, sha256Hash: TOKEN_HASH } },
    });
    const headers = { 'Client-ID': CLIENT_ID, 'X-Device-Id': deviceId, Authorization: 'OAuth ' + AUTH };
    const res = await upstream('https://gql.twitch.tv/gql', { method: 'POST', headers, body }, kind);
    const refused = res.status === 401 || res.status === 403;
    if (refused) await res.body?.cancel().catch(() => {});
    return { refused, json: refused ? null : await res.json().catch(() => null) };
}
async function checkAccount() {
    const { refused, json } = await tokenRequest('twitch', 'master');
    if (refused) return void Object.assign(account, { adFree: false, refused: true, known: true });
    let flags;
    try { flags = JSON.parse(json?.data?.streamPlaybackAccessToken?.value); } catch {}
    if (!flags) return; // network trouble or a Twitch error says nothing about the account: keep the last answer
    Object.assign(account, { adFree: flags.turbo === true || flags.show_ads === false || flags.hide_ads === true, refused: false, known: true });
}

// A token Twitch refuses (expired, revoked, account closed) never falls back to a logged-out fetch: that would hand viewers ads.
async function requestToken(channel, kind = 'master') {
    if (account.refused) throw httpError(502, 'account refused by Twitch');
    const { refused, json } = await tokenRequest(channel, kind);
    if (refused) {
        Object.assign(account, { adFree: false, refused: true, known: true });
        throw httpError(502, 'account refused by Twitch');
    }
    return { spat: json?.data?.streamPlaybackAccessToken, json };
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
    let expiresAt = Date.now() + MASTER_MAX_AGE;
    try {
        const exp = JSON.parse(spat.value).expires * 1000;
        if (exp) expiresAt = Math.min(expiresAt, exp - 60_000);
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
    return { template, urls, expiresAt };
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
    if (path === '/health') return account.adFree ? send(200, 'ok') : send(503, 'unhealthy');
    const client = clientFor(clientKey(req));
    if (!allow(client)) return send(429, 'slow down');
    try {
        let m = path.match(/^\/master\/([a-z0-9_]{1,25})\.m3u8$/i);
        if (m) {
            const channel = m[1].toLowerCase();
            const codecs = normCodecs(new URLSearchParams(query).get('codecs'));
            if (!allowChannel(client, streamKey(channel, codecs))) return send(429, 'too many channels');
            const master = await getMaster(channel, codecs, { client });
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
            return send(200, text, 'application/vnd.apple.mpegurl');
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

const check = () => checkAccount().catch(() => {});
// startup configuration checks only, nothing about viewers; /health stays 503 until the first answer
check().then(() => {
    if (account.refused) console.error('warning: TWITCH_AUTH_TOKEN was refused by Twitch (invalid or expired), /health will report unhealthy');
    else if (account.known && !account.adFree) console.error('warning: Twitch does not serve this account ad-free streams (no Turbo?), /health will report unhealthy');
});
setInterval(check, ACCOUNT_CHECK_MS).unref();

server.headersTimeout = 10_000;
server.requestTimeout = 10_000;
// longer than the tunnel's idle timeout: if we close an idle connection first, the tunnel can reuse it at that moment and answers 502 (no CORS headers, the player sees a network error)
server.keepAliveTimeout = 120_000;

// Keep serving; the server writes no logs at all.
process.on('unhandledRejection', () => {});
for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 3000).unref();
    });
}

server.listen(PORT, HOST);
