// node --test --test-force-exit server/*.test.mjs    DIRECT_MEDIA: the master carries Twitch's own playlist URLs and viewers never need /media.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 1200 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        return new Response('#EXTM3U\n#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="203.0.113.7"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://euc12.playlist.ttvnw.net/v1/playlist/AAA.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhttps://euc12.playlist.ttvnw.net/v1/playlist/BBB.m3u8\n');
    }
    return new Response('#EXTM3U\n#EXTINF:2.0,\nhttps://seg.test.hls.ttvnw.net/1.ts\n');
};

process.env.PORT = '18790';
process.env.BLOCK_ADS = 'false';
process.env.DIRECT_MEDIA = 'true';
process.env.STATS = 'false';
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const get = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18790, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
});

test('the master lists Twitch\'s own media playlists, not this server', async () => {
    const { status, body } = await get('/master/somechannel.m3u8');
    assert.equal(status, 200);
    assert.match(body, /^https:\/\/euc12\.playlist\.ttvnw\.net\/v1\/playlist\/AAA\.m3u8$/m);
    assert.match(body, /^https:\/\/euc12\.playlist\.ttvnw\.net\/v1\/playlist\/BBB\.m3u8$/m);
    assert.ok(!body.includes('/media/'), 'no link points back at the server');
    assert.ok(!body.includes('\u0000'), 'every placeholder was replaced');
    assert.ok(!/USER-IP|203\.0\.113\.7/.test(body), 'the server\'s address is still removed');
});

test('/media keeps working for players that were given its links before', async () => {
    await get('/master/somechannel.m3u8');
    assert.equal((await get('/media/somechannel/0.m3u8')).status, 200);
});
