// node --test --test-force-exit server/*.test.mjs    Whatever a playlist says, the server only ever requests Twitch hosts.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const requested = [];

globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    requested.push(u.hostname);
    if (u.hostname === 'gql.twitch.tv') {
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 1200 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        // a hostile or confused playlist: variants on other hosts, on look-alike hosts, and over plain http
        return new Response([
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=4,CODECS="avc1.4D401F,mp4a.40.2"', 'https://evil.example/v1/playlist/a.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=3,CODECS="avc1.4D401F,mp4a.40.2"', 'https://ttvnw.net.evil.example/v1/playlist/b.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=2,CODECS="avc1.4D401F,mp4a.40.2"', 'http://video.ttvnw.net/v1/playlist/c.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.4D401F,mp4a.40.2"', 'https://euc.playlist.ttvnw.net/v1/playlist/ok.m3u8',
            '',
        ].join('\n'));
    }
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,live\nhttps://seg.test.hls.ttvnw.net/1.ts\n');
};

process.env.PORT = '18793';
process.env.TWITCH_AUTH_TOKEN = 'abcdefghijklmnopqrstuvwxyz1234';
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const get = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18793, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
});

test('variants on other hosts, look-alike hosts or http are dropped from the master', async () => {
    const res = await get('/master/guarded.m3u8');
    assert.equal(res.status, 200);
    assert.equal((res.body.match(/\/media\/guarded\//g) || []).length, 1, 'only the Twitch variant is offered');
});

test('and nothing but Twitch hosts is ever requested', async () => {
    await get('/media/guarded/0.m3u8');
    assert.ok(requested.length > 0);
    assert.ok(requested.every((h) => h.endsWith('.ttvnw.net') || h.endsWith('.twitch.tv')), `requested: ${[...new Set(requested)].join(', ')}`);
});
