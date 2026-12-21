// node --test --test-force-exit server/*.test.mjs    Viewers on different qualities of one channel must not get each other's segments.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const calls = { q1080: 0, q720: 0 };

globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 1200 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        return new Response('#EXTM3U\n' +
            '#EXT-X-STREAM-INF:BANDWIDTH=3600000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITE1080.m3u8\n' +
            '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITE720.m3u8\n');
    }
    const tag = u.pathname.endsWith('SITE1080.m3u8') ? 'q1080' : 'q720';
    calls[tag]++;
    return new Response(`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nhttps://seg.test.hls.ttvnw.net/${tag}/${calls[tag]}.ts\n`);
};

process.env.PORT = '18794';
process.env.TWITCH_AUTH_TOKEN = 'abcdefghijklmnopqrstuvwxyz1234';
globalThis.ADBLOCK_TUNING = { clientMissPerSec: 1000 };
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const get = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18794, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
});
const tags = (body) => [...new Set([...body.matchAll(/hls\.ttvnw\.net\/(\w+)\//g)].map((m) => m[1]))];

test('two viewers on different qualities each keep their own segments, fresh and cached', async () => {
    await get('/master/qualchan.m3u8?codecs=h264');
    for (let round = 0; round < 2; round++) {
        const a = await get('/media/qualchan/0.m3u8?codecs=h264');
        const b = await get('/media/qualchan/1.m3u8?codecs=h264');
        assert.deepEqual(tags(a.body), ['q1080']);
        assert.deepEqual(tags(b.body), ['q720']);
    }
    assert.deepEqual(calls, { q1080: 1, q720: 1 }, 'the second round came from the cache');
    await new Promise((r) => setTimeout(r, 1700));
    const a = await get('/media/qualchan/0.m3u8?codecs=h264');
    assert.deepEqual(tags(a.body), ['q1080']);
    assert.equal(calls.q1080, 2);
});
