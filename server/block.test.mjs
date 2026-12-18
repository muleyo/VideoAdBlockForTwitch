// node --test --test-force-exit server/*.test.mjs    BLOCK_ADS end to end against a mocked Twitch: the ad is swapped for the live stream and counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const T0 = Date.parse('2026-12-15T22:21:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const state = { ad: true, marker: true, maf: false, pbpTokens: 0 };

function media(seq, segs, tag, titleOf = () => 'live') {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${seq}`, `#EXT-X-DATERANGE:ID="playlist-session-1",CLASS="twitch-session",START-DATE="${iso(T0)}",END-ON-NEXT=YES`];
    if (state.maf) lines.push(`#EXT-X-DATERANGE:ID="maf-ad-1",CLASS="twitch-maf-ad",START-DATE="${iso(T0 + 4000)}",PLANNED-DURATION=60.000,END-ON-NEXT=YES,X-TTV-MAF-AD-COMMERCIAL-ID="abc"`);
    let prevAd = false;
    segs.forEach((off, i) => {
        const title = titleOf(i);
        const ad = title !== 'live';
        if (ad && !prevAd && state.marker) lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-${off}",CLASS="twitch-stitched-ad",START-DATE="${iso(T0 + off)}",DURATION=20.321`, '#EXT-X-DISCONTINUITY');
        if (!ad && prevAd) lines.push('#EXT-X-DISCONTINUITY');
        prevAd = ad;
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(T0 + off)}`, `#EXTINF:2.000,${title}`, `https://seg.test.hls.ttvnw.net/${tag}/${off}.ts`);
    });
    return lines.join('\n') + '\n';
}
const offs = Array.from({ length: 12 }, (_, i) => i * 2000);

globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const body = JSON.parse(init.body || '{}');
        if (body.variables?.playerType === 'picture-by-picture') state.pbpTokens++;
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 1200 });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    if (u.hostname === 'usher.ttvnw.net') {
        const pbp = u.searchParams.get('player_type') === 'picture-by-picture';
        if (pbp) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/PBP360.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160,CODECS="avc1.4D401F,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/PBP160.m3u8\n');
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3600000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITE1080.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L153.B0,mp4a.40.2"\nhttps://euc.playlist.ttvnw.net/v1/playlist/SITEHEVC.m3u8\n');
    }
    const name = u.pathname.split('/').pop();
    if (name.startsWith('PBP')) return new Response(media(100, offs, 'pbp'));
    // the account's playlists: 5 live segments, then the ad (when state.ad)
    return new Response(media(100, offs, 'site', (i) => (state.ad && i >= 5 ? 'Amazon|587' : 'live')));
};

process.env.PORT = '18791';
process.env.BLOCK_ADS = 'true';
globalThis.ADBLOCK_TUNING = { clientMissPerSec: 1000 };
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const get = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18791, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
});

test('an H.264 playlist with an ad is served with the live 360p stream in its place, and the ad is counted', async () => {
    await get('/master/blockchan.m3u8?codecs=av1%2Ch265%2Ch264');
    const m = (await get('/master/blockchan.m3u8?codecs=av1%2Ch265%2Ch264')).body.split('\n').filter((l) => l.startsWith('http'));
    const h264 = m.findIndex((l) => l.includes('/media/blockchan/0.m3u8'));
    assert.equal(h264, 0);
    const out = await get('/media/blockchan/0.m3u8?codecs=av1,h265,h264');
    assert.equal(out.status, 200);
    assert.ok(!/Amazon|stitched-ad/.test(out.body), 'no ad in what the player gets');
    assert.match(out.body, /\/site\//, 'the live part before the ad is the account\'s stream');
    assert.match(out.body, /\/pbp\//, 'the break is the 360p stream');
    const stats = JSON.parse((await get('/ads/blockchan')).body);
    assert.equal(stats.n, 1, 'the ad was counted');
    assert.equal(stats.blocking, true, 'and the extension is told the 360p stream is on');
});

test('HEVC playlists get the 360p stream in the break too', async () => {
    const out = await get('/media/blockchan/1.m3u8?codecs=av1,h265,h264');
    assert.equal(out.status, 200);
    assert.ok(!/Amazon/.test(out.body));
    assert.match(out.body, /\/pbp\//);
});

test('the same ad is counted once however often it is polled, and the 360p stream is only asked for during a break', async () => {
    await new Promise((r) => setTimeout(r, 1700));
    await get('/media/blockchan/0.m3u8?codecs=av1,h265,h264');
    assert.equal(JSON.parse((await get('/ads/blockchan')).body).n, 1);
    const tokens = state.pbpTokens;
    state.ad = false;
    await new Promise((r) => setTimeout(r, 1700));
    const after = await get('/media/blockchan/0.m3u8?codecs=av1,h265,h264');
    assert.ok(!/Amazon/.test(after.body));
    assert.equal(state.pbpTokens, tokens, 'nothing asked for once the break is over');
    const nums = after.body.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1];
    assert.ok(Number(nums) >= 100, 'still numbered');
});

test('a client-side ad break (the player fetches the ad, the segments stay live) is not passed on', async () => {
    state.ad = false;
    state.maf = true;
    await get('/master/mafchan.m3u8?codecs=av1%2Ch265%2Ch264');
    const out = await get('/media/mafchan/0.m3u8?codecs=av1,h265,h264');
    assert.equal(out.status, 200);
    assert.ok(!/maf-ad|MAF-AD/i.test(out.body), 'no client-side ad marker for the player to act on');
    assert.match(out.body, /\/site\//, 'the live stream is untouched');
    state.maf = false;
});

test('a break Twitch did not mark (a preroll) is swapped, shown as blocking, and counted once', async () => {
    state.ad = true;
    state.marker = false;
    await get('/master/prechan.m3u8?codecs=av1%2Ch265%2Ch264');
    const out = await get('/media/prechan/0.m3u8?codecs=av1,h265,h264');
    assert.ok(!/Amazon/.test(out.body));
    assert.match(out.body, /\/pbp\//);
    await new Promise((r) => setTimeout(r, 1700));
    await get('/media/prechan/0.m3u8?codecs=av1,h265,h264');
    const stats = JSON.parse((await get('/ads/prechan')).body);
    assert.equal(stats.blocking, true);
    assert.equal(stats.n, 1, 'one ad however often it is polled');
    assert.ok(stats.s > 0);
});
