// node --test --test-force-exit server/*.test.mjs    Runs the real server against a mocked Twitch (global fetch is replaced before it loads).
import test from 'node:test';
import assert from 'node:assert/strict';

const calls = { usher: 0, variant: 0, codecs: [] };
const live = new Set(['alive', 'dies']);

globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 3600, turbo: false, show_ads: true });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        calls.usher++;
        calls.codecs.push(u.searchParams.get('supported_codecs'));
        const channel = u.pathname.split('/').pop().replace('.m3u8', '');
        if (!live.has(channel)) return new Response('offline', { status: 404 });
        return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://video-weaver.test.hls.ttvnw.net/v1/${channel}.m3u8\n`);
    }
    calls.variant++;
    const channel = u.pathname.split('/').pop().replace('.m3u8', '');
    if (!live.has(channel)) return new Response('gone', { status: 404 });
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nhttps://seg.test.hls.ttvnw.net/1.ts\n');
};

process.env.PORT = '18787';
process.env.TWITCH_AUTH_TOKEN = 'abcdefghijklmnopqrstuvwxyz1234';
globalThis.ADBLOCK_TUNING = { livenessSec: 2, negativeSec: 1 };
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

// the mock replaced fetch, so talk to our own server through node:http instead
import http from 'node:http';
const request = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18787, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a master is cached: a second request does not ask Twitch again', async () => {
    const before = calls.usher;
    assert.equal((await request('/master/alive.m3u8')).status, 200);
    assert.equal((await request('/master/alive.m3u8')).status, 200);
    assert.equal(calls.usher - before, 1);
});

test('the viewer\'s codecs decide what Twitch is asked for, h264 stays as fallback, junk is ignored', async () => {
    const hevc = await request('/master/alive.m3u8?codecs=av1%2Ch265%2Ch264');
    assert.equal(calls.codecs.at(-1), 'av1,h265,h264');
    assert.match(hevc.body, /\/media\/alive\/0\.m3u8\?codecs=av1,h265,h264/, 'media links keep the codecs');
    await request('/master/alive.m3u8?codecs=h265');
    assert.equal(calls.codecs.at(-1), 'h265,h264');
    const before = calls.usher;
    await request('/master/alive.m3u8?codecs=evil%2Cvp9');
    assert.equal(calls.usher, before, 'unknown codecs fall back to the cached default master');
    assert.equal((await request('/media/alive/0.m3u8?codecs=av1,h265,h264')).status, 200);
});

test('an idle live stream is probed and stays cached', async () => {
    const usher = calls.usher;
    const variant = calls.variant;
    await sleep(3500);
    assert.ok(calls.variant > variant, 'the stream was probed');
    assert.equal(calls.usher, usher, 'and not re-cached');
    assert.equal((await request('/master/alive.m3u8')).status, 200);
    assert.equal(calls.usher, usher, 'still served from the cache');
});

test('a stream that ended is dropped, and re-cached when a viewer asks again', async () => {
    assert.equal((await request('/master/dies.m3u8')).status, 200);
    const cached = calls.usher;
    assert.equal((await request('/master/dies.m3u8')).status, 200);
    assert.equal(calls.usher, cached, 'cached while alive');

    live.delete('dies');
    await sleep(3500);

    // gone from the cache: the next request goes to Twitch, finds the channel offline
    assert.equal((await request('/master/dies.m3u8')).status, 404);
    assert.ok(calls.usher > cached, 'asked Twitch again instead of serving the dead stream');

    // streamer comes back; once the short offline memory expires the next request caches it again
    live.add('dies');
    await sleep(1200);
    const before = calls.usher;
    assert.equal((await request('/master/dies.m3u8')).status, 200);
    assert.equal(calls.usher - before, 1);
    assert.equal((await request('/master/dies.m3u8')).status, 200);
    assert.equal(calls.usher - before, 1, 'cached again');
});
