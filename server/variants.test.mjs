// node --test --test-force-exit server/*.test.mjs    Viewers on different qualities of one channel must not get each other's segments.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const T0 = Date.parse('2026-12-15T22:21:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const state = { ad: true };
const offs = Array.from({ length: 12 }, (_, i) => i * 2000);

function media(tag, titleOf = () => 'live') {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:100'];
    let prevAd = false;
    offs.forEach((off, i) => {
        const title = titleOf(i);
        const ad = title !== 'live';
        if (ad && !prevAd) lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-${off}",CLASS="twitch-stitched-ad",START-DATE="${iso(T0 + off)}",DURATION=14`, '#EXT-X-DISCONTINUITY');
        if (!ad && prevAd) lines.push('#EXT-X-DISCONTINUITY');
        prevAd = ad;
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(T0 + off)}`, `#EXTINF:2.000,${title}`, `https://seg.test.hls.ttvnw.net/${tag}/${off}.ts`);
    });
    return lines.join('\n') + '\n';
}

globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 1200 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        if (u.searchParams.get('player_type') === 'picture-by-picture') return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/PBP360.m3u8\n');
        return new Response('#EXTM3U\n' +
            '#EXT-X-STREAM-INF:BANDWIDTH=3600000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITE1080.m3u8\n' +
            '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITE720.m3u8\n');
    }
    const name = u.pathname.split('/').pop();
    if (name.startsWith('PBP')) return new Response(media('pbp'));
    const tag = name.startsWith('SITE1080') ? 'q1080' : 'q720';
    return new Response(media(tag, (i) => (state.ad && i >= 5 ? 'Amazon|587' : 'live')));
};

process.env.PORT = '18794';
process.env.BLOCK_ADS = 'true';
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
const tags = (body) => new Set([...body.matchAll(/hls\.ttvnw\.net\/(\w+)\//g)].map((m) => m[1]));

test('two viewers on different qualities each keep their own live segments, during the break and after it', async () => {
    await get('/master/qualchan.m3u8?codecs=h264');
    const a = await get('/media/qualchan/0.m3u8?codecs=h264');
    const b = await get('/media/qualchan/1.m3u8?codecs=h264');
    assert.deepEqual([...tags(a.body)].sort(), ['pbp', 'q1080'], '1080p viewer: its own live segments, then the 360p stream');
    assert.deepEqual([...tags(b.body)].sort(), ['pbp', 'q720'], '720p viewer: its own live segments, then the 360p stream');
    state.ad = false;
    await new Promise((r) => setTimeout(r, 1700));
    const a2 = await get('/media/qualchan/0.m3u8?codecs=h264');
    const b2 = await get('/media/qualchan/1.m3u8?codecs=h264');
    assert.ok(!tags(a2.body).has('q720'), '1080p viewer never gets 720p segments');
    assert.ok(!tags(b2.body).has('q1080'), '720p viewer never gets 1080p segments');
});
