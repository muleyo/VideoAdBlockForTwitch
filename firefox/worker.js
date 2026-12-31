// Runs in the player's web worker (inject.js puts it there): swaps ads for the same stream from a session that doesn't have them.
function ttvAdblockWorkerHook(scope, lib, cfg) {
    'use strict';
    const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
    const TOKEN_HASH = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';
    // the TV kinds first: Twitch doesn't count them, and past some 250 counted ones an address gets an ad with every new session
    const KINDS = [
        { id: 'ps4', type: 'site', platform: 'ps4', login: false },
        { id: 'tvos', type: 'site', platform: 'tvos', login: false },
        { id: 'android', type: 'site', platform: 'android', login: true },
        { id: 'mini', type: 'picture-by-picture', platform: 'web', login: true },
        { id: 'embed', type: 'embed', platform: 'web', login: false },
        { id: 'android-out', type: 'site', platform: 'android', login: false },
        { id: 'autoplay', type: 'autoplay', platform: 'android', login: true },
    ];
    // opened ahead of time: a new one can start with an ad of its own, and a player close to live has no time for that
    const READY = { id: 'ready', type: 'site', platform: 'ps4', login: false };
    const READY_AFTER = 10_000; // not for someone who only looks in
    // gets the ad some seconds after it was opened: good for one look, and that shows the past half minute
    const MOBILE = { id: 'mobile', type: 'mobile_player', platform: 'web', login: false };
    const HURRY = 800; // an answer that takes longer is not waited for alone
    const RETRY_AD = 4000; // a session that has the ad is looked at again after this; left alone for long it would not get through its ads
    const RETRY_NEW = 8000; // Twitch counts these, and after too many every new one starts with an ad
    const RETRY_FAIL = 20_000;
    const FRESH = 5000; // what a search found after its poll stopped waiting is still good for the next one
    const LITTLE = 3; // seconds loaded: with less the picture would stop before the next poll
    const SHARE = 1200; // a source's playlist is shared between polls this close together
    const ARCHIVE_EVERY = 2500;
    const ARCHIVE_RETRY = 120_000;
    const ARCHIVE_STALE = 25_000; // it gets a piece every 10 s or so
    const WAIT_ANNOUNCED = 1000;
    const WAIT_PLAYING = 1500; // the player has a few seconds buffered: it can be told "nothing new yet" meanwhile
    const WAIT_START = 8000; // at the start of a stream there is nothing to show yet
    const FETCH_TIMEOUT = 5000;
    const TAIL = 2; // live segments behind the ad before a stream is used again
    const MAX_STREAMS = 6;

    const FULL = 20; // seconds loaded ahead: with some more than this, a cut makes Twitch's player drop what comes after it
    const LOW = 12; // too little to live off until the recording has something new: that takes a piece of 10 s and a poll
    const JOIN = 14; // plays out the recording down to this before live follows; polls can be 10 s apart
    const PAST = 20; // live segments kept in mind, a playlist shows some 15
    const BACK = 10; // how many of them the player goes back: a new look is good for that long then
    const MORE = 9; // seconds loaded at which the next look is due
    const LOADING = 4000;

    lib.followCodec(scope); // Chromium's player has its buffers in here; inject.js does the same for a player that has them in the page

    const realFetch = scope.fetch.bind(scope);
    const bc = new scope.BroadcastChannel(cfg.channel);
    let enabled = cfg.enabled !== false;
    let auth = typeof cfg.auth === 'string' ? cfg.auth : '';
    bc.onmessage = (e) => {
        if (!e.data) return;
        if (e.data.k === 'loaded' && e.data.page === cfg.page) for (const answer of asked.splice(0)) answer(e.data.s);
        if (e.data.k !== 'cfg') return;
        enabled = e.data.enabled !== false;
        if (typeof e.data.auth === 'string') auth = e.data.auth;
    };

    // how many seconds the player has loaded ahead of the picture, null when the page does not say
    const asked = [];
    const loaded = (stream) => new Promise((resolve) => {
        if (stream.small) { resolve(null); return; }
        const timer = setTimeout(() => resolve(null), 250);
        asked.push((s) => { clearTimeout(timer); resolve(typeof s === 'number' ? s : null); });
        bc.postMessage({ k: 'loaded?', page: cfg.page });
    });

    const variants = new Map(); // media playlist url -> { stream, quality, want }
    const streams = []; // one per master playlist the player asked for
    // localStorage 'ttv-adblock-debug' = 1 reports what the hook does, for bug reports
    const dbg = (m) => { if (cfg.debug) bc.postMessage({ k: 'dbg', m }); };
    const get = (url, init) => realFetch(url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT), ...init });

    // a master playlist starts a new session of the player: its numbers start over with it
    function noteMaster(url, text) {
        const channel = (url.match(/\/(?:hls|master)\/([A-Za-z0-9_]+)\.m3u8/) || [])[1];
        if (!channel) return;
        let codecs = 'h264';
        let login = true;
        try {
            const q = new URL(url).searchParams;
            codecs = q.get('supported_codecs') || codecs;
            // a viewer banned from the channel watches signed out (inject.js), and with the login no other session would open either
            login = !/"user_id":\s*null/.test(q.get('token'));
        } catch {}
        const list = lib.parseMaster(text);
        // Twitch opens a small second player during some breaks: what happens to that one is not for the page's own
        const small = !list.some((v) => v.height > 360);
        const stream = { channel: channel.toLowerCase(), codecs, login, small, time: new lib.Timeline(), sessions: new Map(), current: null, search: null, archive: null, seen: new Set(), lastBreak: 0, inBreak: false, found: null, past: null, replaying: false, backAt: -Infinity, fedAt: 0, freshAt: 0, readyAt: Date.now() + READY_AFTER };
        streams.push(stream);
        list.forEach((v, i) => variants.set(v.url, { stream, quality: i, want: v }));
        if (streams.length > MAX_STREAMS) {
            const gone = streams.shift();
            for (const [u, v] of variants) if (v.stream === gone) variants.delete(u);
        }
    }

    async function gql(body, login) {
        const headers = { 'Client-ID': CLIENT_ID };
        // the viewer's login goes to Twitch's own API and nowhere else; no cookies ride along
        if (login) headers.Authorization = 'OAuth ' + auth;
        const res = await get('https://gql.twitch.tv/gql', { method: 'POST', headers, body: JSON.stringify(body) });
        return (await res.json()).data || {};
    }
    const authOf = (stream) => (stream.login ? auth : '');
    const tokenRequest = (variables) => ({ operationName: 'PlaybackAccessToken', variables, extensions: { persistedQuery: { version: 1, sha256Hash: TOKEN_HASH } } });

    async function openSession(stream, kind) {
        const data = await gql(tokenRequest({ isLive: true, login: stream.channel, isVod: false, vodID: '', playerType: kind.type, platform: kind.platform }), kind.login && authOf(stream));
        const t = data.streamPlaybackAccessToken;
        if (!t || !t.value) throw new Error('no token');
        const usher = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${stream.channel}.m3u8`);
        // ttvpbp: the extension's own marker, so its redirect to a Turbo server (if one is set) leaves this request alone
        usher.search = new URLSearchParams({
            allow_source: 'true', fast_bread: 'true', p: String((Math.random() * 1e7) | 0), platform: kind.platform, player_backend: 'mediaplayer',
            player_type: kind.type, playlist_include_framerate: 'true', reassignments_supported: 'true', sig: t.signature,
            token: t.value, supported_codecs: stream.codecs, transcode_mode: 'cbr_v1', ttvpbp: '1',
        }).toString();
        const res = await get(usher.href);
        if (!res.ok) throw new Error('usher ' + res.status);
        const list = lib.parseMaster(await res.text());
        if (!list.length) throw new Error('no variant');
        return list;
    }

    // One look at a kind of session: its playlist for the wanted quality, or null when it has the ad or can't be had.
    async function look(stream, kind, want) {
        let s = stream.sessions.get(kind.id);
        if (!s) { s = { variants: null, badUntil: 0, last: new Map() }; stream.sessions.set(kind.id, s); }
        if (s.badUntil > Date.now()) return null;
        try {
            if (!s.variants) {
                s.opening ||= openSession(stream, kind).finally(() => { s.opening = null; });
                s.variants = await s.opening;
            }
            const v = lib.pickVariant(s.variants, want);
            if (!v) return null;
            const had = s.last.get(v.url);
            if (had && Date.now() - had.at < SHARE) return had.out;
            const res = await get(v.url);
            if (!res.ok) throw new Error('playlist ' + res.status);
            const p = lib.parseMedia(lib.dropMaf(await res.text()));
            // ads it is through with stay listed for half a minute: what counts is the live part behind them
            const segments = lib.liveTail(p);
            const coming = p.announced && !lib.hasAd(p); // it would have to be left again with the next poll
            if (coming || segments.length < Math.min(TAIL, p.segments.length) || !segments.length || segments[segments.length - 1].live === null) {
                dbg(`${kind.id}: ${coming ? 'gets' : 'has'} the ad too (${p.segments.length} segments, ${segments.length} live behind it)`);
                s.badUntil = Date.now() + RETRY_AD;
                return null;
            }
            const out = { kind: kind.id, height: v.height, sig: sigOf(v), segments, prefetch: p.prefetch, source: lib.liveSource(p) };
            s.last.set(v.url, { at: Date.now(), out });
            return out;
        } catch (err) {
            dbg(`${kind.id}: ${err && err.message}`);
            s.variants = null;
            s.badUntil = Date.now() + RETRY_FAIL;
            return null;
        }
    }
    const sigOf = (v) => `${v.height}p${v.fps}|${v.codecs}`;

    // The first clean one in the wanted quality, else the highest of all; the next lot starts when one has nothing or takes long.
    const bestOf = (lots, ask, want, onSecond) => new Promise((resolve) => {
        let best = null;
        let open = 0;
        let next = 0;
        let timer = 0;
        const start = () => {
            clearTimeout(timer);
            if (next === lots.length) { if (!open) resolve(best); return; }
            if (next === 1) onSecond();
            const lot = lots[next++];
            open += lot.length;
            timer = setTimeout(start, HURRY);
            for (const kind of lot) ask(kind).then((out) => {
                open--;
                if (out && (!best || out.height > best.out.height)) best = { kind, out };
                if (out && out.height >= want.height) next = lots.length;
                else if (open) return;
                else if (!best) { start(); return; }
                clearTimeout(timer);
                resolve(best);
            });
        };
        start();
    });

    const usable = (stream) => (stream.sessions.get(READY.id)?.variants ? [READY] : []).concat(KINDS.filter((k) => !k.login || authOf(stream)), authOf(stream) ? [] : { ...KINDS[KINDS.length - 1], login: false });

    // Looked at only until it is clean: after that it would get the ads of the next break like the player's own.
    async function getReady(stream, want) {
        if (stream.small || Date.now() < stream.readyAt) return;
        stream.readyAt = Infinity;
        if (!await look(stream, READY, want)) stream.readyAt = Date.now() + RETRY_AD;
    }

    // The best session without the ad: the one in use while it stays clean, else the likeliest two, then all the others.
    async function findLive(stream, want) {
        if (stream.current) {
            const kind = stream.current;
            const out = await look(stream, kind, want);
            if (out) return out;
            dbg(`${kind.id} has the ad now`);
            if (stream.current === kind) stream.current = null;
        }
        const kinds = usable(stream);
        // what was clean last time is the likeliest to be clean again
        kinds.sort((a, b) => (b.id === stream.lastGood) - (a.id === stream.lastGood));
        const best = await bestOf([kinds.slice(0, 2), kinds.slice(2)], (kind) => look(stream, kind, want), want, () => archiveOf(stream));
        if (!best) return null;
        stream.current = best.kind;
        stream.lastGood = best.kind.id;
        remember(stream, best.out.sig, best.out.segments);
        return best.out;
    }

    // The recording Twitch writes of the running broadcast: no ads in it, full quality, some seconds behind. Not every channel has one.
    async function openArchive(stream) {
        const data = await gql({
            query: 'query($l:String!){user(login:$l){videos(first:1,type:ARCHIVE,sort:TIME){edges{node{id status}}}}}', variables: { l: stream.channel },
        });
        const video = data.user && data.user.videos && data.user.videos.edges[0] && data.user.videos.edges[0].node;
        if (!video || video.status !== 'RECORDING') throw new Error('none');
        const t = (await gql(tokenRequest({ isLive: false, login: '', isVod: true, vodID: video.id, playerType: 'site', platform: 'web' }), authOf(stream))).videoPlaybackAccessToken;
        if (!t || !t.value) throw new Error('no token');
        const q = new URLSearchParams({ allow_source: 'true', platform: 'web', player_backend: 'mediaplayer', playlist_include_framerate: 'true', supported_codecs: stream.codecs, sig: t.signature, token: t.value });
        const res = await get(`https://usher.ttvnw.net/vod/v2/${video.id}.m3u8?${q}`);
        if (!res.ok) throw new Error('usher ' + res.status);
        return { id: video.id, variants: lib.parseMaster(await res.text()) };
    }

    // It is asked for ahead of time, while the live sessions are still being tried.
    async function archiveOf(stream) {
        const a = stream.archive ||= { video: null, opening: null, badUntil: 0, last: new Map() };
        if (!a.video && a.badUntil <= Date.now()) {
            await (a.opening ||= openArchive(stream).then((video) => { a.video = video; }, (err) => {
                dbg(`recording: ${err && err.message}`);
                a.badUntil = Date.now() + ARCHIVE_RETRY;
            }).finally(() => { a.opening = null; }));
        }
        return a;
    }

    async function lookArchive(stream, want) {
        const a = await archiveOf(stream);
        if (!a.video) return null;
        try {
            const v = lib.pickVariant(a.video.variants, want);
            if (!v) return null;
            const had = a.last.get(v.url);
            if (had && Date.now() - had.at < ARCHIVE_EVERY) return had.out;
            const res = await get(v.url);
            if (!res.ok) throw new Error('playlist ' + res.status);
            const segments = lib.parseArchive(await res.text(), v.url, a.video.id);
            if (!segments.length) return null;
            // it can stop for good while the video still counts as running
            const newest = segments[segments.length - 1].archive;
            if (a.newest !== newest) { a.newest = newest; a.grown = Date.now(); }
            if (Date.now() - a.grown > ARCHIVE_STALE) throw new Error('has ended');
            const out = { kind: 'recording', archive: true, height: v.height, sig: 'rec|' + sigOf(v), segments, prefetch: [] };
            a.last.set(v.url, { at: Date.now(), out });
            return out;
        } catch (err) {
            dbg(`recording: ${err && err.message}`);
            a.video = null;
            a.badUntil = Date.now() + ARCHIVE_RETRY;
            return null;
        }
    }

    // The live segments seen last in one quality, the player's own or another session's: they carry the same numbers.
    function remember(stream, sig, segments) {
        const segs = segments.filter((s) => s.live !== null);
        if (!segs.length) return;
        const past = stream.past;
        const last = past && past.sig === sig ? past.segs[past.segs.length - 1].live : null;
        // another quality, or the broadcast started counting over
        if (last === null || segs[segs.length - 1].live < last - PAST) stream.past = { sig, segs };
        else past.segs = past.segs.concat(segs.filter((s) => s.live > last)).slice(-PAST);
    }

    // No recording either: the player goes back a little in what was live, and a look at a new session now and then carries it on.
    async function replay(stream, want) {
        const sig = sigOf(want);
        const { time } = stream;
        // what was given out just now is still being loaded, and of the small player nothing is known
        const left = time.lastKind !== 'archive' ? 0 : stream.small || Date.now() - stream.fedAt < LOADING ? Infinity : await loaded(stream);
        const same = () => !!stream.past && stream.past.sig === sig;
        const going = time.lastKind === 'archive' && stream.replaying;
        // from live it may go back to what was seen, but to no part twice; from there on only to what is new
        const seen = time.lastKind === 'live' ? stream.backAt : time.at;
        const more = () => same() && stream.past.segs[stream.past.segs.length - 1].at > seen;
        if (!more() && !(left > MORE && same()) && Date.now() > stream.freshAt) {
            stream.freshAt = Date.now() + RETRY_NEW;
            stream.sessions.delete(MOBILE.id);
            const out = await look(stream, MOBILE, want);
            if (out) remember(stream, out.sig, out.segments);
        }
        if (!more() && (!(left > LITTLE) || (going && !same()))) return null;
        if (!more() && !going) return undefined; // nothing new yet
        const segments = stream.past.segs.filter((s) => going || s.at > seen).map((s) => ({ ...s, live: null, archive: `live/${s.live}` }));
        return { kind: 'replay', archive: true, back: BACK, height: want.height, sig, segments, prefetch: [] };
    }

    const findSource = async (stream, want) => await findLive(stream, want) || await lookArchive(stream, want) || replay(stream, want);

    // One search at a time per stream and quality; polls that come meanwhile share it.
    function find(stream, want) {
        if (stream.search && stream.search.want === want) return stream.search.run;
        const run = findSource(stream, want);
        const search = { want, run };
        stream.search = search;
        run.then((out) => { stream.found = { want, out, at: Date.now() }; }).finally(() => { if (stream.search === search) stream.search = null; }).catch(() => {});
        return run;
    }

    const within = (promise, ms) => new Promise((resolve) => {
        const timer = setTimeout(() => resolve(undefined), ms);
        promise.then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(null); });
    });

    // tells the page: the swap is on (banner), and how many new ads it covered (statistics)
    function report(stream, site) {
        let ads = site.dateranges.filter((r) => r.cls === 'twitch-stitched-ad');
        if (!ads.length) {
            // no break marker: one ad per stretch, a pause of 15 s ends it
            const now = Date.now();
            if (now - stream.lastBreak > 15_000) ads = [{ id: 'm' + now, dur: site.segments.reduce((t, s) => t + (s.ad ? s.dur : 0), 0) }];
            stream.lastBreak = now;
        }
        let n = 0;
        let s = 0;
        for (const a of ads) {
            if (stream.seen.has(a.id)) continue;
            stream.seen.add(a.id);
            n++;
            s += a.dur;
        }
        if (stream.seen.size > 100) stream.seen = new Set(ads.map((a) => a.id));
        bc.postMessage({ k: 'block', channel: stream.channel, n, s });
    }

    // What the player gets instead of its playlist, or null to leave it as Twitch sent it.
    async function swap(v, site) {
        const { time, small, channel } = v.stream;
        const before = time.lastKind;
        const out = await cover(v, site);
        const now = time.lastKind;
        if (small) return out;
        const tell = (k, more) => bc.postMessage({ k, page: cfg.page, channel, ...more });
        // the page gets the player the rest of the way to the live edge, and stops that for the next recording
        if (before === 'archive' ? now === 'live' : before !== now && now === 'archive') tell(before === 'archive' ? 'live' : 'recording');
        // the ad is all there is: the page covers it, picture and sound
        if (now === 'ad') tell('ad', { going: before === 'ad' });
        else if (before === 'ad') tell('adover');
        return out;
    }

    async function cover({ stream, quality, want }, site) {
        const time = stream.time;
        const tail = lib.liveTail(site);
        // it stays listed for half a minute after it is over
        const over = lib.hasAd(site) && tail.length >= TAIL && tail[tail.length - 1].live !== null;
        const ad = over ? false : lib.hasAd(site) || site.announced;
        if (ad && !stream.inBreak) {
            // sessions of an earlier break would get as many ads as the player's own, new ones get fewer
            const ready = stream.sessions.get(READY.id);
            stream.sessions.clear();
            if (ready && ready.variants) stream.sessions.set(READY.id, ready);
            stream.current = null;
            stream.found = null;
            stream.replaying = false;
            stream.backAt = -Infinity;
            stream.readyAt = Date.now() + READY_AFTER;
        }
        stream.inBreak = ad;
        const own = sigOf(want);
        const live = async (segments, sig, extra) => {
            const wait = time.lastKind === 'archive' && time.sent.has(quality) && (await loaded(stream)) > JOIN;
            if (!wait) time.add(quality, segments, sig);
            return time.render(quality, site, wait ? {} : extra);
        };
        const recorded = async (src) => {
            // a quality with nothing listed yet can't wait: the ad would be all there is
            const ahead = time.lastKind === 'archive' || !time.sent.get(quality)?.length ? 0 : await loaded(stream);
            if (ahead <= FULL) {
                const { last } = time;
                time.addArchive(quality, src.segments, src.sig, !src.back && ahead > LOW, src.back);
                if (time.last !== last) stream.fedAt = Date.now();
                stream.replaying = !!src.back;
                if (src.back) stream.backAt = src.segments[src.segments.length - 1].at;
            }
            return time.render(quality, site);
        };
        if (!lib.hasAd(site)) {
            remember(stream, own, site.segments);
            // the ad comes with the next poll, and until then the player lives off what it has: it gets what goes on without the ad now
            const src = site.announced && await within(find(stream, want), WAIT_ANNOUNCED);
            if (src) {
                report(stream, site);
                if (!time.active) time.note(site);
                if (time.lastKind !== 'archive') time.add(quality, site.segments, own);
                return src.archive ? recorded(src) : live(src.segments, src.sig, { prefetch: src.prefetch, source: src.source });
            }
            if (src === undefined && time.lastKind === 'archive' && time.sent.has(quality)) return time.render(quality, site);
            if (!site.announced) getReady(stream, want);
            if (!time.active) { time.note(site); return null; }
            const out = await live(site.segments, own, { prefetch: site.prefetch, source: lib.liveSource(site) });
            if (!time.natural(quality, site)) return out;
            time.active = false;
            time.sent.clear();
            time.note(site);
            return null;
        }
        if (over) {
            stream.current = null;
            remember(stream, own, tail);
            getReady(stream, want);
            if (!time.active) { time.note(site); return null; }
            return live(tail, own, { prefetch: site.prefetch, source: lib.liveSource(site) });
        }
        // what is live before it; an earlier ad can still be listed ahead of that
        let from = site.segments.length - tail.length;
        while (from > 0 && site.segments[from - 1].ad) from--;
        const head = site.segments.slice(0, from).filter((s) => !s.ad && s.live !== null);
        remember(stream, own, head);
        let src = await within(find(stream, want), time.last === null ? WAIT_START : WAIT_PLAYING);
        if (src === undefined && stream.found && stream.found.want === want && Date.now() - stream.found.at < FRESH) src = stream.found.out;
        dbg(`ad in ${stream.channel}#${quality} (${own.split('|')[0]}): ${src ? `${src.kind} ${src.height}p` : src === null ? 'no source without it' : 'still looking'}`);
        if (src === null && !time.active) { time.note(site); return null; }
        if (head.length && time.lastKind !== 'archive') time.add(quality, head, own);
        if (src) {
            report(stream, site);
            return src.archive ? recorded(src) : live(src.segments, src.sig, { prefetch: src.prefetch, source: src.source });
        }
        // its numbers have to follow what was swapped in before
        if (src === null) {
            time.addAd(quality, site.segments, own);
            return time.render(quality, site, { ranges: true });
        }
        return time.render(quality, site);
    }

    async function mediaPlaylist(url, raw) {
        const text = lib.dropMaf(raw);
        const v = variants.get(url);
        if (!v) return text;
        const site = lib.parseMedia(text);
        const out = await swap(v, site);
        if (out) return out;
        return site.announced && !lib.hasAd(site) ? lib.dropAnnouncement(text) : text;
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
        } catch (err) {
            dbg('hook: ' + (err && err.message));
            return res;
        }
    };
}
if (typeof module !== 'undefined') module.exports = ttvAdblockWorkerHook;
