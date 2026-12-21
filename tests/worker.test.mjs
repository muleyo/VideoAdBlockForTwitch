// node --test --test-force-exit tests/*.test.mjs    The fetch hook of the player's worker against a mocked Twitch: the ad is swapped for the live stream and reported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hook = require('../chrome/worker.js');
const lib = require('../chrome/swaplib.js')();

const T0 = Date.parse('2026-12-15T22:21:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const offs = Array.from({ length: 12 }, (_, i) => i * 2000);

// what the mock Twitch serves right now
const twitch = { ad: true, marker: true, maf: false, adPbp: false, gql: [], usher: [], pbpDown: false };

function media(seq, tag, titleOf = () => 'live') {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${seq}`, `#EXT-X-DATERANGE:ID="playlist-session-1",CLASS="twitch-session",START-DATE="${iso(T0)}",END-ON-NEXT=YES`];
    if (twitch.maf) lines.push(`#EXT-X-DATERANGE:ID="maf-ad-1",CLASS="twitch-maf-ad",START-DATE="${iso(T0 + 4000)}",PLANNED-DURATION=60.000,END-ON-NEXT=YES`);
    let prevAd = false;
    offs.forEach((off, i) => {
        const title = titleOf(i);
        const ad = title !== 'live';
        if (ad && !prevAd && twitch.marker) lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-${off}",CLASS="twitch-stitched-ad",START-DATE="${iso(T0 + off)}",DURATION=20.321`, '#EXT-X-DISCONTINUITY');
        if (!ad && prevAd) lines.push('#EXT-X-DISCONTINUITY');
        prevAd = ad;
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(T0 + off)}`, `#EXTINF:2.000,${title}`, `https://seg.test.hls.ttvnw.net/${tag}/${off}.ts`);
    });
    return lines.join('\n') + '\n';
}

async function twitchFetch(url) {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const body = JSON.parse(arguments[1]?.body || '{}');
        twitch.gql.push({ type: body.variables.playerType, credentials: arguments[1]?.credentials, headers: arguments[1]?.headers });
        if (arguments[1]?.headers?.Authorization !== 'OAuth viewertoken1234') return new Response('{}', { status: 401 });
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 1200 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        const type = u.searchParams.get('player_type');
        twitch.usher.push({ type, href: u.href });
        if (type !== 'site') {
            if (twitch.pbpDown) return new Response('nope', { status: 500 });
            return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/${type}360.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/${type}160.m3u8\n`);
        }
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3600000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITE1080.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L153.B0,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITEHEVC.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/AUDIO.m3u8\n');
    }
    const name = u.pathname.split('/').pop();
    if (/^picture-by-picture/.test(name)) return new Response(media(100, 'pbp', twitch.adPbp ? () => 'Amazon|1' : undefined));
    if (name === 'AUDIO.m3u8') return new Response(media(100, 'audio'));
    // the viewer's own playlists: 5 live segments, then the ad (while twitch.ad)
    return new Response(media(100, 'site', (i) => (twitch.ad && i >= 5 ? 'Amazon|587' : 'live')));
}

// the worker's global scope, as far as the hook touches it
const posts = [];
class FakeChannel {
    constructor(name) { this.name = name; FakeChannel.all.push(this); }
    postMessage(m) { posts.push(m); }
}
FakeChannel.all = [];

function newWorker(cfg = { channel: 'ttv-adblock', enabled: true, auth: 'viewertoken1234' }) {
    const scope = { fetch: twitchFetch, BroadcastChannel: FakeChannel, crypto: globalThis.crypto };
    hook(scope, lib, cfg);
    return scope;
}

async function viewer(scope, channel = 'hook') {
    await scope.fetch(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8?player_type=site`);
}
const SITE = 'https://euc.playlist.ttvnw.net/v1/playlist/SITE1080.m3u8';

test('a playlist with an ad is served with the live 360p stream in the break, and the ad is reported once', async () => {
    Object.assign(twitch, { ad: true, marker: true, maf: false, adPbp: false, gql: [], usher: [], pbpDown: false });
    posts.length = 0;
    const w = newWorker();
    await viewer(w);
    const res = await w.fetch(SITE);
    const out = await res.text();
    assert.equal(res.status, 200);
    assert.ok(!/Amazon|stitched-ad/.test(out), 'no ad in what the player gets');
    assert.match(out, /\/site\//, 'the live part before the ad is the viewer\'s own stream');
    assert.match(out, /\/pbp\//, 'the break is the 360p stream');
    assert.deepEqual(posts.map((p) => [p.k, p.channel, p.n]), [['block', 'hook', 1]]);
    // the next poll of the same break: still swapped, but not counted again
    const again = await (await w.fetch(SITE)).text();
    assert.match(again, /\/pbp\//);
    assert.deepEqual(posts.map((p) => p.n), [1, 0]);
});

test('the ad-free session uses the viewer\'s login for Twitch\'s API only, and its usher request carries the marker that keeps a Turbo server redirect away', async () => {
    const g = twitch.gql[0];
    assert.equal(g.type, 'picture-by-picture');
    assert.equal(g.credentials, 'omit', 'no cookies ride along');
    assert.equal(g.headers.Authorization, 'OAuth viewertoken1234');
    const u = twitch.usher.find((x) => x.type !== 'site');
    assert.equal(u.type, 'picture-by-picture');
    assert.match(u.href, /[?&]ttvpbp=1(&|$)/);
    assert.ok(!u.href.includes('viewertoken'), 'the login is not in the playlist request');
});

test('HEVC playlists get the 360p stream too, audio-only playlists are left alone', async () => {
    Object.assign(twitch, { ad: true, gql: [], usher: [] });
    const w = newWorker();
    await viewer(w);
    const hevc = await (await w.fetch('https://euc.playlist.ttvnw.net/v1/playlist/SITEHEVC.m3u8')).text();
    assert.match(hevc, /\/pbp\//);
    const audio = await (await w.fetch('https://euc.playlist.ttvnw.net/v1/playlist/AUDIO.m3u8')).text();
    assert.ok(!/\/pbp\//.test(audio));
});

test('signed out, nothing is requested and the playlist goes out as Twitch sent it', async () => {
    Object.assign(twitch, { ad: true, gql: [], usher: [] });
    posts.length = 0;
    const w = newWorker({ channel: 'ttv-adblock', enabled: true, auth: '' });
    await viewer(w, 'signedout');
    const out = await (await w.fetch(SITE)).text();
    assert.match(out, /Amazon/);
    assert.equal(twitch.gql.length, 0);
    assert.equal(posts.length, 0);
});

test('when the picture-by-picture stream shows ads itself, the ad stays', async () => {
    Object.assign(twitch, { ad: true, adPbp: true, gql: [], usher: [] });
    const w = newWorker();
    await viewer(w, 'pbpads');
    const out = await (await w.fetch(SITE)).text();
    assert.match(out, /Amazon/);
    twitch.adPbp = false;
});

test('when the ad-free stream cannot be had the playlist goes out as Twitch sent it', async () => {
    Object.assign(twitch, { ad: true, pbpDown: true });
    posts.length = 0;
    const w = newWorker();
    await viewer(w, 'down');
    const out = await (await w.fetch(SITE)).text();
    assert.match(out, /Amazon/, 'the ad stays, never worse than without the extension');
    assert.equal(posts.length, 0);
    twitch.pbpDown = false;
});

test('playlists without an ad are not touched, client-side ad markers are dropped', async () => {
    Object.assign(twitch, { ad: false, maf: false, gql: [], usher: [] });
    const w = newWorker();
    await viewer(w, 'plain');
    const plain = await (await w.fetch(SITE)).text();
    assert.equal(plain, media(100, 'site'));
    assert.equal(twitch.gql.length, 0, 'no ad-free session is started while there is nothing to cover');
    twitch.maf = true;
    const maf = await (await w.fetch(SITE)).text();
    assert.ok(!/twitch-maf-ad/.test(maf), 'the marker that only stalls the player is gone');
    assert.match(maf, /\/site\//);
    twitch.maf = false;
});

test('switched off, nothing is touched', async () => {
    Object.assign(twitch, { ad: true, gql: [], usher: [] });
    posts.length = 0;
    const w = newWorker({ channel: 'ttv-adblock', enabled: false, auth: 'viewertoken1234' });
    await viewer(w, 'off');
    const out = await (await w.fetch(SITE)).text();
    assert.match(out, /Amazon/);
    assert.equal(twitch.gql.length, 0);
    // and the popup's switch reaches a worker that is already running
    FakeChannel.all.at(-1).onmessage({ data: { k: 'cfg', enabled: true } });
    assert.ok(!/Amazon/.test(await (await w.fetch(SITE)).text()));
});
