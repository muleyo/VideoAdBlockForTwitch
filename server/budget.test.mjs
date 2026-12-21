// node --test --test-force-exit server/*.test.mjs    One client must not be able to spend the shared Twitch budget on requests that can't be cached.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const calls = { variant: 0 };
globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 3600 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        // five variants, so five different playlist indexes exist
        const variants = [0, 1, 2, 3, 4].map((i) => `#EXT-X-STREAM-INF:BANDWIDTH=${i}\nhttps://video-weaver.test.hls.ttvnw.net/v1/${i}.m3u8`).join('\n');
        return new Response('#EXTM3U\n' + variants + '\n');
    }
    calls.variant++;
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nhttps://seg.test.hls.ttvnw.net/1.ts\n');
};

process.env.PORT = '18789';
process.env.TWITCH_AUTH_TOKEN = 'abcdefghijklmnopqrstuvwxyz1234';
globalThis.ADBLOCK_TUNING = { clientMissPerSec: 1 }; // burst of 2
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const request = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18789, path }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
});

test('requests that need Twitch are limited per client, cached ones are not', async () => {
    assert.equal(await request('/master/somechannel.m3u8'), 200); // miss 1
    assert.equal(await request('/media/somechannel/0.m3u8'), 200); // miss 2
    const before = calls.variant;
    const statuses = [];
    for (let i = 1; i < 5; i++) statuses.push(await request(`/media/somechannel/${i}.m3u8`)); // each one a miss
    assert.ok(statuses.includes(429), 'a client that only asks for uncached playlists is stopped');
    assert.ok(calls.variant - before < 4, 'and Twitch was not asked for all of them');
    // what is already cached costs nothing
    assert.equal(await request('/master/somechannel.m3u8'), 200);
    assert.equal(await request('/media/somechannel/0.m3u8'), 200);
});
