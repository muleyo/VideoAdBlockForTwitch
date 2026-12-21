// node --test --test-force-exit server/*.test.mjs    A refused Twitch login must never turn into logged-out playlists.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const calls = { withAuth: 0, withoutAuth: 0, usher: 0 };

globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        if (init.headers?.Authorization) {
            calls.withAuth++;
            return new Response(JSON.stringify({ error: 'Unauthorized', status: 401 }), { status: 401 });
        }
        calls.withoutAuth++;
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 1200 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        calls.usher++;
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/x.m3u8\n');
    }
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nhttps://seg.test.hls.ttvnw.net/1.ts\n');
};

process.env.PORT = '18792';
process.env.TWITCH_AUTH_TOKEN = 'abcdefghijklmnopqrstuvwxyz1234';
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const get = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18792, path }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
});

test('/health says 503 when Twitch refuses the token', async () => {
    assert.equal(await get('/health'), 503);
    assert.equal(calls.withAuth, 1, 'the startup probe');
});

test('playlist requests fail with 502 instead of going logged out', async () => {
    assert.equal(await get('/master/one.m3u8'), 502);
    assert.equal(await get('/master/two.m3u8'), 502);
    assert.equal(calls.withoutAuth, 0, 'never asked Twitch without the account');
    assert.equal(calls.usher, 0);
});
