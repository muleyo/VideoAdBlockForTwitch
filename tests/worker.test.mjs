// node --test --test-force-exit tests/*.test.mjs    The fetch hook of the player's worker against a mocked Twitch: which sources it tries, and what it makes of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hook = require('../chrome/worker.js');
const lib = require('../chrome/swaplib.js')();

const T0 = Date.parse('2026-12-27T01:08:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const PL = 'https://euc.playlist.ttvnw.net/v1/playlist/';
const TOKEN = 'viewertoken1234';

// what the mock Twitch serves right now; adOn: the sessions that carry the ad, as "type@platform" with "+" for a signed-in one
const fresh = { ended: false, ad: 'mid', marker: true, maf: false, announce: false, adOn: () => false, down: () => false, recording: 'RECORDING', vodStatus: 200, pieces: 300, at: 100, slow: 0, prefetch: 0, gql: [], usher: [], playlists: [] };
const twitch = {};
const setTwitch = (o = {}) => Object.assign(twitch, structuredClone({ ...fresh, adOn: 0, down: 0 }), { adOn: fresh.adOn, down: fresh.down, endOn: null, announceOn: () => false }, o);

function media(tag, first, count, { adFrom = Infinity, adTo = Infinity, again = Infinity, announce = twitch.announce } = {}) {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${first}`, `#EXT-X-DATERANGE:ID="playlist-session-1",CLASS="twitch-session",START-DATE="${iso(T0)}",END-ON-NEXT=YES`];
    if (twitch.maf) lines.push(`#EXT-X-DATERANGE:ID="maf-ad-1",CLASS="twitch-maf-ad",START-DATE="${iso(T0 + 4000)}",PLANNED-DURATION=60.000,END-ON-NEXT=YES`);
    if (announce) lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-7",CLASS="twitch-stitched-ad",START-DATE="${iso(T0 + 900_000)}",DURATION=20.321`);
    lines.push(`#EXT-X-TWITCH-ELAPSED-SECS:${(first * 2).toFixed(3)}`);
    if (adFrom > 0) lines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`);
    for (let i = 0; i < count; i++) {
        const off = (first + i) * 2000;
        const ad = (i >= adFrom && i < adTo) || i >= again;
        if (i === adTo) lines.push('#EXT-X-DISCONTINUITY', `#EXT-X-TWITCH-LIVE-SEQUENCE:${first + i}`);
        if (i === adFrom || i === again) lines.push(...(twitch.marker ? [`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${iso(T0 + off)}",DURATION=20.321`] : []), '#EXT-X-DISCONTINUITY');
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(T0 + off)}`, `#EXTINF:2.000,${ad ? 'Amazon|587' : 'live'}`, `https://seg.test.hls.ttvnw.net/${ad ? 'ad' : tag}/${first + i}.ts`);
    }
    for (let i = 0; i < twitch.prefetch; i++) lines.push(`#EXT-X-TWITCH-PREFETCH:https://seg.test.hls.ttvnw.net/${tag}/${first + count + i}.ts`);
    return lines.join('\n') + '\n';
}
const variant = (res, codec, url) => `#EXT-X-STREAM-INF:BANDWIDTH=3600000,${res ? `RESOLUTION=${res},` : ''}CODECS="${codec}mp4a.40.2",FRAME-RATE=60.000\n${url}\n`;
const FULL = [['1920x1080', 'avc1.64002A,', '1080'], ['640x360', 'avc1.4D401F,', '360'], ['', '', 'audio']];

async function twitchFetch(url, init = {}) {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const body = JSON.parse(init.body || '{}');
        twitch.gql.push({ type: body.variables.playerType, platform: body.variables.platform, vod: body.variables.isVod, query: body.query, credentials: init.credentials, auth: init.headers?.Authorization });
        if (body.query) return Response.json({ data: { user: { videos: { edges: twitch.recording ? [{ node: { id: '77', status: twitch.recording } }] : [] } } } });
        const t = { value: JSON.stringify({ a: init.headers?.Authorization ? '+' : '' }), signature: 's' };
        return Response.json({ data: body.variables.isVod ? { videoPlaybackAccessToken: t } : { streamPlaybackAccessToken: t } });
    }
    if (u.hostname === 'usher.ttvnw.net') {
        twitch.usher.push(u.href);
        if (u.pathname.startsWith('/vod/')) return new Response(twitch.vodStatus === 200 ? '#EXTM3U\n' + FULL.map(([r, c, q]) => variant(r, c, `https://d1.cloudfront.net/x/${q}/index-dvr.m3u8`)).join('') : 'no', { status: twitch.vodStatus });
        const type = u.searchParams.get('player_type');
        const id = u.searchParams.has('ttvpbp') ? `${type}@${u.searchParams.get('platform')}${JSON.parse(u.searchParams.get('token')).a}` : 'OWN';
        if (twitch.down(id)) return new Response('no', { status: 500 });
        const rows = type === 'picture-by-picture' || type === 'autoplay' || type === 'small' ? FULL.slice(1, 2) : FULL;
        return new Response('#EXTM3U\n' + rows.map(([r, c, q]) => variant(r, c, `${PL}${encodeURIComponent(id)}/${q}.m3u8`)).join(''));
    }
    if (u.hostname === 'd1.cloudfront.net') {
        return new Response(`#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-TWITCH-TOTAL-SECS:${twitch.pieces * 10}.000\n` + Array.from({ length: twitch.pieces }, (_, i) => `#EXTINF:10.000,\n${i}.ts`).join('\n') + '\n');
    }
    const [id, file] = u.pathname.split('/').slice(-2).map(decodeURIComponent);
    twitch.playlists.push(id);
    if (twitch.slow) await new Promise((r) => setTimeout(r, id === 'OWN' ? 0 : twitch.slow));
    const tag = `${id}-${file.replace('.m3u8', '')}`;
    if (id !== 'OWN') return new Response(media(tag, twitch.at, 15, twitch.endOn?.(id) ? { adFrom: 0, adTo: 12 } : { adFrom: twitch.adOn(id) ? 0 : Infinity, announce: twitch.announce && twitch.announceOn(id) }));
    return new Response(media(tag, twitch.at, 15, { adFrom: { mid: 5, pre: 0, second: 0, gap: 0, none: Infinity }[twitch.ad], ...(twitch.ad === 'second' && { adTo: 5, again: 10 }), ...(twitch.ad === 'gap' && { adTo: 14 }) }) + (twitch.ended ? '#EXT-X-ENDLIST\n' : ''));
}

// the worker's global scope, as far as the hook touches it
const posts = [];
const page = { loaded: 2 }; // seconds the player has loaded ahead
class FakeChannel {
    constructor(name) { this.name = name; FakeChannel.all.push(this); }
    postMessage(m) {
        if (m.k !== 'loaded?') posts.push(m);
        else if (page.loaded !== undefined) queueMicrotask(() => this.onmessage({ data: { k: 'loaded', page: m.page, s: page.loaded } }));
    }
}
FakeChannel.all = [];

async function newWorker({ auth = '', enabled = true, channel = 'hook', small = false, hang = () => false, token = '' } = {}) {
    posts.length = 0;
    page.loaded = 2;
    const scope = { fetch: async (url, init) => { await hang(String(url)); return twitchFetch(url, init); }, BroadcastChannel: FakeChannel };
    hook(scope, lib, { channel: 'ttv-adblock', page: 'page-1', enabled, auth });
    await scope.fetch(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8?player_type=${small ? 'small' : 'site'}&supported_codecs=av1,h265,h264&token=${encodeURIComponent(token)}`);
    return { scope, poll: async (q = '1080') => (await scope.fetch(`${PL}OWN/${q}.m3u8`)).text() };
}
const nameOf = (url) => url.split('/').pop();
const files = (text) => lib.parseMedia(text).segments.map((s) => s.url.split('/').slice(-2).join('/').replace(/^.*index-dvr.*$/, ''));
const from = (text) => [...new Set(files(text).map((f) => decodeURIComponent(f.split('/')[0])))];

test('signed out: an ad is covered in full quality by a session that does not have it, and counted once', async () => {
    setTwitch({ adOn: (id) => id !== 'site@ps4' });
    const w = await newWorker();
    const out = await w.poll();
    assert.ok(!/Amazon|stitched-ad/.test(out));
    assert.deepEqual(from(out), ['OWN-1080', 'site@ps4-1080'], 'the player\'s own stream up to the ad, then the other session');
    assert.equal(lib.parseMedia(out).segments.length, 15);
    await w.poll();
    assert.deepEqual(posts.map((p) => [p.k, p.channel, p.n]), [['block', 'hook', 1], ['block', 'hook', 0]]);
    assert.ok(twitch.gql.every((g) => !g.auth), 'no login is made up');
});

test('a break takes only the two TV sessions while they stay clean: Twitch does not count those', async () => {
    setTwitch({ adOn: () => false });
    const w = await newWorker({ auth: TOKEN });
    for (let i = 0; i < 4; i++) {
        assert.deepEqual(from(await w.poll()).at(-1), 'site@ps4-1080');
        twitch.at += 2;
        await new Promise((r) => setTimeout(r, 1250));
    }
    assert.deepEqual(twitch.usher.slice(1).map((u) => new URL(u).searchParams.get('platform')).sort(), ['ps4', 'tvos']);
    assert.equal(twitch.gql.length, 2, 'the recording is not asked for either');
});

test('an announced ad: the player goes on with the clean session at once, not only when the ad is there', async () => {
    setTwitch({ ad: 'none', announce: true, prefetch: 1, announceOn: (id) => id !== 'site@tvos', adOn: () => false });
    const w = await newWorker();
    const out = await w.poll();
    assert.doesNotMatch(out, /stitched-ad/);
    assert.deepEqual(from(out), ['OWN-1080']);
    assert.match(out, /PREFETCH:\S*site@tvos-1080/, 'what comes next is the clean session\'s; the PS4 one gets the ad as well');
    Object.assign(twitch, { at: 110, ad: 'mid' }); // the ad comes right behind the last segment
    await new Promise((r) => setTimeout(r, 1300));
    assert.deepEqual(from(await w.poll()), ['OWN-1080', 'site@tvos-1080']);
});

test('an answer that takes long is not waited for alone: the others are asked meanwhile', async () => {
    let release;
    const hang = new Promise((r) => { release = r; });
    setTwitch({ adOn: (id) => id === 'site@tvos' });
    const w = await newWorker({ hang: (u) => u.includes('platform=ps4') && hang });
    const started = Date.now();
    page.loaded = 1;
    await w.poll();
    const out = await w.poll();
    assert.deepEqual(from(out), ['OWN-1080', 'embed@web-1080']);
    assert.ok(Date.now() - started < 2000);
    release();
});

test('signed in: the Android session comes with the login and full quality, the 360p one only when that has the ad', async () => {
    setTwitch({ adOn: (id) => id !== 'site@android+' && id !== 'picture-by-picture@web+' });
    let w = await newWorker({ auth: TOKEN });
    assert.deepEqual(from(await w.poll()), ['OWN-1080', 'site@android+-1080']);
    setTwitch({ adOn: (id) => id !== 'picture-by-picture@web+' });
    w = await newWorker({ auth: TOKEN });
    assert.deepEqual(from(await w.poll()), ['OWN-1080', 'picture-by-picture@web+-360']);
});

test('a viewer who is banned and watches signed out: the sessions for the break are opened without the login too', async () => {
    setTwitch({ adOn: (id) => id !== 'autoplay@android' });
    const w = await newWorker({ auth: TOKEN, token: '{"adblock":false,"user_id":null,"version":3}' });
    assert.deepEqual(from(await w.poll()), ['OWN-1080', 'autoplay@android-360']);
    setTwitch({ adOn: () => true });
    await (await newWorker({ auth: TOKEN, token: '{"adblock":false,"user_id":null,"version":3}' })).poll();
    assert.ok(twitch.gql.some((g) => g.vod) && twitch.gql.every((g) => !g.auth), 'nor for the recording');
    setTwitch({ adOn: (id) => id !== 'site@android+' });
    assert.deepEqual(from(await (await newWorker({ auth: TOKEN, token: '{"adblock":false,"user_id":123,"version":3}' })).poll()), ['OWN-1080', 'site@android+-1080']);
});

test('the login goes to Twitch\'s API only, without cookies; playlist requests carry the marker that keeps a Turbo server redirect away', async () => {
    setTwitch({ adOn: () => true });
    const w = await newWorker({ auth: TOKEN });
    await w.poll();
    assert.ok(twitch.gql.some((g) => g.auth === `OAuth ${TOKEN}`));
    assert.ok(twitch.gql.every((g) => g.credentials === 'omit'));
    const mine = twitch.usher.slice(1);
    assert.ok(mine.length > 0 && mine.every((h) => !h.includes(TOKEN)));
    assert.ok(mine.filter((h) => !h.includes('/vod/')).every((h) => /[?&]ttvpbp=1(&|$)/.test(h)));
});

test('when every session has the ad, the recording of the broadcast plays on, and then the live stream again', async () => {
    setTwitch({ adOn: () => true });
    const w = await newWorker();
    let out = await w.poll();
    assert.deepEqual(files(out).slice(-2), ['1080/298.ts', '1080/299.ts']);
    assert.ok(!/Amazon|stitched-ad/.test(out));
    Object.assign(twitch, { ad: 'none', at: 130 });
    out = await w.poll();
    assert.deepEqual(files(out).slice(-3), ['OWN-1080/142.ts', 'OWN-1080/143.ts', 'OWN-1080/144.ts']);
    const nums = lib.parseMedia(out);
    assert.equal(nums.segments.at(-4).url, 'https://d1.cloudfront.net/x/1080/299.ts', 'right behind the recording');
    await w.poll();
    assert.deepEqual(posts.filter((p) => p.k !== 'block').map((p) => [p.k, p.page]), [['recording', 'page-1'], ['live', 'page-1']], 'the page is told once each');
});

test('a recording that gets nothing new is given up, the player does not wait for it forever', async (t) => {
    const now = Date.now;
    t.after(() => { Date.now = now; });
    setTwitch({ adOn: () => true });
    const w = await newWorker();
    page.loaded = 8;
    await w.poll();
    for (const [after, pieces, last] of [[15, 300, '1080/299.ts'], [20, 301, '1080/300.ts'], [40, 301, '1080/300.ts']]) {
        Date.now = () => now() + after * 1000;
        twitch.pieces = pieces;
        assert.deepEqual(files(await w.poll()).slice(-1), [last], `after ${after} s`);
        assert.deepEqual(posts.filter((p) => p.k === 'ad'), [], 'a piece can take its time');
    }
    Date.now = () => now() + 50_000;
    assert.deepEqual(files(await w.poll()).slice(-1), ['1080/300.ts'], 'and not back to what was live when the break began');
    Date.now = () => now() + 61_000;
    page.loaded = 1;
    assert.match(await w.poll(), /Amazon/);
});

test('what happens to Twitch\'s small second player is not told to the page: it would move the big one', async () => {
    setTwitch({ adOn: () => true });
    const w = await newWorker({ small: true });
    page.loaded = 28; // the big player's
    assert.deepEqual(files(await w.poll('360')).slice(-1), ['360/299.ts'], 'the ad is covered there too');
    Object.assign(twitch, { ad: 'none', at: 130 });
    assert.deepEqual(files(await w.poll('360')).slice(-1), ['OWN-360/144.ts'], 'and how much the big one has loaded does not count');
    assert.deepEqual(posts.filter((p) => p.k !== 'block'), []);
});

test('the end of the stream reaches the player during a break', async () => {
    setTwitch({ adOn: () => true });
    const w = await newWorker();
    assert.doesNotMatch(await w.poll(), /ENDLIST/);
    twitch.ended = true;
    assert.match(await w.poll(), /#EXT-X-ENDLIST\n$/);
});

test('switches to and from the recording wait until the player has little enough loaded', async () => {
    setTwitch({ ad: 'none', adOn: () => true, at: 1400, pieces: 283 }); // live from 2800 s to 2830 s of the broadcast
    const w = await newWorker();
    await w.poll();
    twitch.ad = 'mid';
    page.loaded = 28;
    assert.deepEqual(from(await w.poll()), ['OWN-1080'], 'plenty loaded: no cut yet, and no ad either');
    page.loaded = 15;
    assert.deepEqual(from(await w.poll()), ['OWN-1080'], 'still enough to wait for something new in the recording');
    twitch.pieces = 284;
    await new Promise((r) => setTimeout(r, 2600));
    assert.deepEqual(files(await w.poll()).slice(-1), ['1080/283.ts'], 'not back to pieces it has seen');
    // the ad is over, the recording is played out first
    Object.assign(twitch, { ad: 'none', at: 1430 });
    page.loaded = 18;
    assert.deepEqual(files(await w.poll()).slice(-1), ['1080/283.ts']);
    page.loaded = 9;
    assert.deepEqual(files(await w.poll()).slice(-1), ['OWN-1080/1444.ts']);
});

test('waiting for the recording does not free the numbers of prefetched segments', async () => {
    setTwitch({ ad: 'none', adOn: () => true, at: 1400, pieces: 283, prefetch: 2 });
    const w = await newWorker();
    const last = lib.parseMedia(await w.poll());
    const used = last.mediaSeq + last.segments.length - 1 + 2;
    Object.assign(twitch, { ad: 'mid', at: 1410, prefetch: 0 }); // the ad comes right behind the last segment
    page.loaded = 28;
    await w.poll();
    await w.poll();
    page.loaded = 5;
    const out = lib.parseMedia(await w.poll());
    const first = out.segments.findIndex((s) => s.url.includes('cloudfront'));
    assert.ok(first >= 0 && out.mediaSeq + first > used, `the recording starts at ${out.mediaSeq + first}, the player has up to ${used}`);
});

test('a quality picked early in a break gets the recording at once, however much is loaded', async () => {
    setTwitch({ ad: 'none', adOn: () => true, at: 1400, pieces: 283 });
    const w = await newWorker();
    await w.poll();
    twitch.ad = 'pre';
    page.loaded = 28;
    const out = await w.poll();
    assert.ok(!/Amazon|stitched-ad/.test(out));
    assert.deepEqual(files(out).slice(-1), ['1080/282.ts']);
});

test('without an answer from the page the switches happen right away', async () => {
    setTwitch({ adOn: () => true });
    const w = await newWorker();
    page.loaded = undefined;
    assert.deepEqual(files(await w.poll()).slice(-1), ['1080/299.ts']);
    Object.assign(twitch, { ad: 'none', at: 130 });
    assert.deepEqual(files(await w.poll()).slice(-1), ['OWN-1080/144.ts']);
});

test('an ad at the start is covered too, a slow answer is waited for', async () => {
    setTwitch({ ad: 'pre', adOn: (id) => id !== 'site@ps4', slow: 1700 });
    const w = await newWorker();
    const out = await w.poll();
    assert.deepEqual(from(out), ['site@ps4-1080']);
    assert.equal(lib.parseMedia(out).mediaSeq, 100);
});

test('while the search takes long, a playing stream is told nothing new instead of being shown the ad', async () => {
    setTwitch({ ad: 'none', adOn: (id) => id !== 'site@ps4' });
    const w = await newWorker();
    await w.poll();
    Object.assign(twitch, { ad: 'mid', slow: 2200 });
    const out = await w.poll();
    assert.deepEqual(from(out), ['OWN-1080']);
    assert.ok(!/Amazon/.test(out));
    await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual(from(await w.poll()), ['OWN-1080', 'site@ps4-1080']);
});

test('a source that gets the ad in the middle of the break is replaced by the next one, the numbers run on', async () => {
    let bad = 'embed@web';
    setTwitch({ adOn: (id) => !['site@ps4', 'embed@web'].includes(id) || id === bad });
    const w = await newWorker();
    const one = lib.parseMedia(await w.poll());
    bad = 'site@ps4';
    twitch.at = 104;
    await new Promise((r) => setTimeout(r, 1300));
    // embed was seen with the ad a moment ago: it gets another look after a few seconds, until then the recording serves
    const two = lib.parseMedia(await w.poll());
    assert.ok(two.segments.every((s) => !s.ad));
    const last = one.mediaSeq + one.segments.length - 1;
    assert.equal(two.mediaSeq + two.segments.length - 1 > last, true, 'the player gets something new');
});

test('every session gets the ad, no recording: the player goes back in what was live, a look at a new session carries it on', async (t) => {
    const now = Date.now;
    t.after(() => { Date.now = now; });
    const mobile = () => twitch.usher.filter((u) => u.includes('player_type=mobile_player')).length;
    setTwitch({ ad: 'none', recording: '', adOn: (id) => id !== 'mobile_player@web' });
    const w = await newWorker();
    await w.poll();
    Object.assign(twitch, { ad: 'mid', at: 110 }); // live up to 114
    let out = await w.poll();
    assert.doesNotMatch(out, /Amazon|stitched-ad/);
    assert.deepEqual(files(out).slice(-10).map(decodeURIComponent), Array.from({ length: 10 }, (_, i) => `OWN-1080/${105 + i}.ts`));
    assert.ok(lib.parseMedia(out).segments.at(-10).disc);
    Object.assign(twitch, { ad: 'pre', at: 112 });
    page.loaded = 15;
    assert.deepEqual(files(await w.poll()).slice(-1), ['OWN-1080/114.ts'], 'there is enough for now');
    assert.equal(mobile(), 0);
    page.loaded = 8;
    Date.now = () => now() + 5000;
    out = await w.poll();
    assert.deepEqual(files(out).slice(-13).map(decodeURIComponent), ['OWN-1080/114.ts', ...Array.from({ length: 12 }, (_, i) => `mobile_player@web-1080/${115 + i}.ts`)]);
    await w.poll();
    assert.equal(mobile(), 1);
    // the break is over: played out, then live
    Object.assign(twitch, { ad: 'none', at: 140 });
    page.loaded = 5;
    assert.deepEqual(files(await w.poll()).slice(-3), ['OWN-1080/152.ts', 'OWN-1080/153.ts', 'OWN-1080/154.ts']);
    assert.deepEqual(posts.filter((p) => p.k !== 'block').map((p) => p.k), ['recording', 'live']);
});

test('an announced ad that every session gets: the player goes back at once, it has not enough loaded to wait for the ad', async () => {
    setTwitch({ ad: 'none', recording: '' });
    const w = await newWorker();
    page.loaded = 1.7;
    await w.poll();
    Object.assign(twitch, { announce: true, announceOn: () => true, at: 101 });
    const out = await w.poll();
    assert.doesNotMatch(out, /stitched-ad/);
    assert.deepEqual(files(out).slice(-11), ['OWN-1080/115.ts', ...Array.from({ length: 10 }, (_, i) => `OWN-1080/${106 + i}.ts`)]);
    // the next polls come before that is loaded, one of them in another quality
    assert.deepEqual(files(await w.poll('360')).slice(-1), ['OWN-360/115.ts']);
    assert.deepEqual(files(await w.poll()).slice(-1), ['OWN-1080/115.ts']);
    assert.deepEqual(posts.filter((p) => p.k !== 'block').map((p) => p.k), ['recording'], 'and it does not go back to live in between');
    assert.ok(!twitch.usher.some((u) => u.includes('mobile_player')));
});

test('the next break comes while the ad of the last one is still listed: there is live video to go back to', async () => {
    setTwitch({ ad: 'pre', recording: '', adOn: () => true });
    const w = await newWorker();
    await w.poll();
    Object.assign(twitch, { ad: 'second', at: 105 }); // ads, live 110 to 114, ads
    const part = lib.parseMedia(await w.poll()).segments.slice(-10);
    assert.ok(part.every((s) => !s.ad));
    assert.deepEqual(part.slice(-5).map((s) => nameOf(s.url)), ['110.ts', '111.ts', '112.ts', '113.ts', '114.ts']);
});

test('no part is played again and again: when nothing new can be had the ad goes through, and what is new afterwards is used', async (t) => {
    const now = Date.now;
    let ahead = 0;
    Date.now = () => now() + ahead;
    t.after(() => { Date.now = now; });
    let clean = false;
    setTwitch({ ad: 'none', recording: '', adOn: (id) => id !== 'mobile_player@web' || !clean });
    const w = await newWorker();
    await w.poll();
    Object.assign(twitch, { ad: 'mid', at: 110 });
    await w.poll();
    Object.assign(twitch, { ad: 'pre', at: 118 });
    page.loaded = 1;
    for (let i = 0; i < 3; i++) {
        ahead += 9000;
        const out = await w.poll();
        assert.match(out, /Amazon/);
        assert.ok(files(out).filter((f) => f === 'OWN-1080/114.ts').length <= 2, 'once live, once more after going back');
    }
    clean = true;
    ahead += 9000;
    twitch.at = 125;
    const out = await w.poll();
    assert.deepEqual(files(out).slice(-1).map(decodeURIComponent), ['mobile_player@web-1080/139.ts']);
    assert.deepEqual(posts.filter((p) => p.k.startsWith('ad')).map((p) => [p.k, p.going]), [['ad', false], ['ad', true], ['ad', true], ['adover', undefined]], 'the page knows when to cover it');
    // the ad again, with those of its first stretch still listed: both qualities get the same pieces under the same numbers
    clean = false;
    ahead += 9000;
    twitch.at = 130;
    const ads = (text) => { const p = lib.parseMedia(text); return p.segments.map((s, i) => [p.mediaSeq + i, s.ad ? nameOf(s.url) : 'live']).slice(-3); };
    const high = ads(await w.poll());
    assert.deepEqual(high.map((a) => a[1]), ['142.ts', '143.ts', '144.ts']);
    assert.deepEqual(ads(await w.poll('360')), high);
});

test('one live piece between two ads is no reason to go back over the same part again', async (t) => {
    const now = Date.now;
    let ahead = 0;
    Date.now = () => now() + ahead;
    t.after(() => { Date.now = now; });
    setTwitch({ ad: 'none', recording: '', adOn: () => true });
    const w = await newWorker();
    await w.poll();
    Object.assign(twitch, { ad: 'mid', at: 110 });
    await w.poll();
    page.loaded = 1;
    for (const [ad, at] of [['pre', 112], ['gap', 113], ['pre', 114]]) {
        ahead += 9000;
        Object.assign(twitch, { ad, at });
        const out = await w.poll();
        assert.match(out, /Amazon/);
        assert.ok(files(out).filter((f) => f === 'OWN-1080/112.ts').length <= 2);
    }
    assert.equal(posts.filter((p) => p.k === 'recording').length, 1);
});

test('the end of a break, when new sessions start with an ad: the sessions kept running since its start take over', async (t) => {
    const now = Date.now;
    let ahead = 0;
    Date.now = () => now() + ahead;
    t.after(() => { Date.now = now; });
    const seen = new Map();
    // as measured on Twitch: the ones kept running get through their ads before the player's own session does, if they are looked at
    setTwitch({ ad: 'none', recording: '', adOn: (id) => {
        seen.set(id, (seen.get(id) || 0) + 1);
        return id !== 'site@ps4' || seen.get(id) < 3;
    } });
    const w = await newWorker();
    await w.poll();
    Object.assign(twitch, { ad: 'mid', at: 110 });
    let out;
    for (let i = 0; i < 6; i++) {
        out = await w.poll();
        assert.ok(!/Amazon/.test(out));
        Object.assign(twitch, { ad: 'pre', at: twitch.at + 1 });
        page.loaded = 13 - i;
        ahead += 2000;
        await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(seen.get('site@ps4') >= 3, 'kept running meanwhile');
    const opened = twitch.usher.filter((u) => u.includes('platform=ps4')).length;
    assert.equal(opened, 1, 'and never opened anew, that would start its ads over');
    out = await w.poll();
    assert.ok(!/Amazon/.test(out));
    assert.equal(from(out).at(-1), 'site@ps4-1080');
    // the next break starts with sessions of its own, besides the one that waits for it
    Object.assign(twitch, { ad: 'none', at: twitch.at + 20 });
    await w.poll();
    ahead += 60_000;
    twitch.ad = 'mid';
    await w.poll();
    assert.equal(twitch.usher.filter((u) => u.includes('platform=ps4')).length, 3);
});

test('a session waits for the break: it covers the ad when no new one can be opened any more', async (t) => {
    const now = Date.now;
    let ahead = 0;
    t.after(() => { Date.now = now; });
    Date.now = () => now() + ahead;
    const settle = () => new Promise((r) => setTimeout(r, 20));
    setTwitch({ ad: 'none', recording: '' });
    const w = await newWorker({ auth: TOKEN });
    await w.poll();
    await settle();
    assert.equal(twitch.usher.length, 1, 'not for someone who only looks in');
    for (let i = 0; i < 5; i++) {
        ahead += 15_000;
        await w.poll();
        await settle();
    }
    assert.deepEqual(twitch.usher.slice(1).map((u) => new URL(u).searchParams.get('platform')), ['ps4'], 'one, and it stays the same');
    assert.ok(twitch.gql.every((g) => !g.auth));
    assert.equal(twitch.playlists.filter((p) => p === 'site@ps4').length, 1, 'and is left alone, or it would get the ads of the next break');
    Object.assign(twitch, { ad: 'mid', at: 110, down: () => true });
    ahead += 5000;
    const out = await w.poll();
    assert.deepEqual(from(out), ['OWN-1080', 'site@ps4-1080']);
    assert.doesNotMatch(out, /Amazon/);
});

test('a waiting session that starts with an ad is looked at until it is through with it', async (t) => {
    const now = Date.now;
    let ahead = 0;
    t.after(() => { Date.now = now; });
    Date.now = () => now() + ahead;
    setTwitch({ ad: 'none', adOn: () => true });
    const w = await newWorker();
    for (let i = 0; i < 8; i++) {
        ahead += 5000;
        await w.poll();
        await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(twitch.playlists.filter((p) => p === 'site@ps4').length >= 5);
    assert.equal(twitch.usher.length, 2);
});

test('a session that is through its ads is used while they are still listed', async () => {
    setTwitch({ recording: '', adOn: (id) => id !== 'site@ps4', endOn: (id) => id === 'site@ps4' });
    const w = await newWorker();
    const out = await w.poll();
    assert.ok(!/Amazon/.test(out));
    assert.deepEqual(files(out).slice(-3), ['site@ps4-1080/112.ts', 'site@ps4-1080/113.ts', 'site@ps4-1080/114.ts']);
});

test('a search that takes longer than a poll waits is not lost: the next poll gets what it found', async () => {
    setTwitch({ ad: 'none', recording: '', adOn: (id) => id !== 'site@ps4' });
    const w = await newWorker();
    await w.poll();
    Object.assign(twitch, { ad: 'mid', slow: 2000 });
    assert.deepEqual(from(await w.poll()), ['OWN-1080']);
    await new Promise((r) => setTimeout(r, 2500)); // done meanwhile, and too old to be shared
    assert.deepEqual(from(await w.poll()), ['OWN-1080', 'site@ps4-1080']);
});

test('nothing clean at the start of a stream: there is nothing to go back to, the page covers the ad', async () => {
    setTwitch({ ad: 'pre', recording: '', adOn: () => true });
    const w = await newWorker();
    assert.match(await w.poll(), /Amazon/);
    assert.deepEqual(posts.map((p) => p.k), ['ad']);
});

test('nothing clean for long, or Twitch\'s API down: the player gets what Twitch sent instead of nothing at all', async (t) => {
    const now = Date.now;
    t.after(() => { Date.now = now; });
    for (const o of [{ recording: 'RECORDED' }, { vodStatus: 403 }, { down: (id) => id !== 'OWN', vodStatus: 500 }]) {
        Date.now = now;
        setTwitch({ adOn: () => true, ...o });
        const w = await newWorker();
        assert.ok(!/Amazon/.test(await w.poll()));
        Date.now = () => now() + 11_000;
        twitch.ad = 'pre';
        page.loaded = 1;
        const out = await w.poll();
        assert.match(out, /Amazon/);
        assert.match(out, /stitched-ad/);
        assert.equal(lib.parseMedia(out).segments.filter((s) => s.ad).length, 3, 'only the newest pieces, not all that are listed');
        assert.deepEqual(posts.filter((p) => p.k === 'ad').map((p) => p.page), ['page-1'], 'the page covers it');
        twitch.at += 1;
        const next = lib.parseMedia(await w.poll()).segments.filter((s) => s.ad).map((s) => nameOf(s.url));
        assert.deepEqual(next, ['112.ts', '113.ts', '114.ts', '115.ts'], 'and then one after the other');
    }
});

test('playlists without an ad are not touched and start no other session; ad markers alone never reach the page', async () => {
    setTwitch({ ad: 'none' });
    const w = await newWorker();
    assert.equal(await w.poll(), media('OWN-1080', 100, 15));
    twitch.maf = true;
    assert.ok(!/twitch-maf-ad/.test(await w.poll()));
    assert.equal(twitch.gql.length, 0);
    twitch.maf = false;
    twitch.announce = true;
    const out = await w.poll();
    assert.ok(!/stitched-ad/.test(out));
    assert.match(out, /OWN-1080/);
    assert.ok(twitch.gql.length > 0, 'the search starts with the announcement');
});

test('an audio-only player gets the audio of the other session', async () => {
    setTwitch({ adOn: (id) => id !== 'site@ps4' });
    const w = await newWorker();
    assert.deepEqual(from(await w.poll('audio')), ['OWN-audio', 'site@ps4-audio']);
});

test('switched off, nothing is touched; switched on again, a running player is covered', async () => {
    await new Promise((r) => setTimeout(r, 50)); // the test before leaves searches that came second, they would count here
    setTwitch({ adOn: (id) => id !== 'site@ps4' });
    const w = await newWorker({ enabled: false });
    assert.match(await w.poll(), /Amazon/);
    assert.equal(twitch.gql.length, 0);
    FakeChannel.all.at(-1).onmessage({ data: { k: 'cfg', enabled: true } });
    assert.ok(!/Amazon/.test(await w.poll()));
});
