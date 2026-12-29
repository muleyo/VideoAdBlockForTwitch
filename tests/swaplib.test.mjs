// node --test --test-force-exit tests/*.test.mjs    The playlist swap on playlists shaped like real captures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { parseMedia, parseArchive, parseMaster, pickVariant, hasAd, liveTail, Timeline, dropAnnouncement, followCodec } = createRequire(import.meta.url)('../chrome/swaplib.js')();

const T0 = Date.parse('2026-12-27T01:08:13.729Z');
const iso = (ms) => new Date(ms).toISOString();

// parts: ['L', firstLiveNumber, count] or ['A', count]; the clock runs off by 235 ms with every ad, as it does on Twitch
function playlist(mediaSeq, parts, { tag = 'site', prefetch = 0, marked = true, title = 'Amazon|2474283100495.0', map = '' } = {}) {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${mediaSeq}`, '#EXT-X-TWITCH-ELAPSED-SECS:1000.000', '#EXT-X-TWITCH-TOTAL-SECS:1030.000',
        `#EXT-X-DATERANGE:ID="playlist-session-1",CLASS="twitch-session",START-DATE="${iso(T0)}",END-ON-NEXT=YES`];
    let ms = T0;
    parts.forEach(([kind, a, b], pi) => {
        if (kind === 'A') {
            if (marked) lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-${ms}",CLASS="twitch-stitched-ad",START-DATE="${iso(ms)}",DURATION=30.235`);
            lines.push('#EXT-X-DISCONTINUITY');
            for (let i = 0; i < a; i++, ms += 2000) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(ms)}`, `#EXTINF:2.000,${title}`, `https://seg.test.hls.ttvnw.net/ad/${ms}.ts`);
            ms += 235;
        } else {
            if (pi > 0) lines.push('#EXT-X-DISCONTINUITY');
            lines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${a}`);
            if (map) lines.push(map);
            for (let i = 0; i < b; i++, ms += 2000) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(ms)}`, '#EXTINF:2.000,live', `https://seg.test.hls.ttvnw.net/${tag}/${a + i}.ts`);
        }
    });
    for (let i = 0; i < prefetch; i++) lines.push(`#EXT-X-TWITCH-PREFETCH:https://seg.test.hls.ttvnw.net/${tag}/prefetch${i}.ts`);
    return lines.join('\n') + '\n';
}
const P = (...args) => parseMedia(playlist(...args));
const nameOf = (url) => url.split('/').slice(-2).join('/');
// what the player has after a poll: number -> file
function take(player, text) {
    const p = parseMedia(text);
    p.segments.forEach((s, i) => {
        const n = p.mediaSeq + i;
        if (player.has(n)) assert.equal(player.get(n), nameOf(s.url), `number ${n} keeps its file`);
        player.set(n, nameOf(s.url));
    });
    return p;
}
const archive = (count, { pdt = false, map = false } = {}) => ['#EXTM3U', '#EXT-X-TARGETDURATION:10', ...(map ? ['#EXT-X-MAP:URI="init-0.mp4"'] : []), '#EXT-X-MEDIA-SEQUENCE:0', `#EXT-X-TWITCH-TOTAL-SECS:${count * 10}.000`,
    ...Array.from({ length: count }, (_, i) => (pdt ? `#EXT-X-PROGRAM-DATE-TIME:${iso(T0 + i * 10000)}\n` : '') + `#EXTINF:10.000,\n${i}.ts`)].join('\n') + '\n';

test('every live segment knows its number in the broadcast, before and after an ad', () => {
    const p = P(500, [['L', 500, 3], ['A', 4], ['L', 520, 2]]);
    assert.deepEqual(p.segments.map((s) => s.live), [500, 501, 502, null, null, null, null, 520, 521]);
    assert.equal(p.segments.filter((s) => s.ad).length, 4);
    assert.deepEqual(liveTail(p).map((s) => s.live), [520, 521]);
});

test('an ad is recognised with and without a break marker, a rerun\'s own segment titles are not ads', () => {
    assert.ok(hasAd(P(0, [['A', 3]], { marked: false })));
    assert.ok(hasAd(P(0, [['A', 3]], { title: 'slate' })));
    const rerun = parseMedia(playlist(0, [['L', 10, 5]]).replaceAll(',live', ',My old broadcast'));
    assert.ok(!hasAd(rerun));
});

test('of an announced ad nothing gets through, its prefetched pieces included', () => {
    const plain = playlist(500, [['L', 500, 14]], { prefetch: 1 }); // the last live segment is still to come, then the ad's first two
    const announced = plain + `#EXT-X-DATERANGE:ID="stitched-ad-1-30235000000",CLASS="twitch-stitched-ad",START-DATE="${iso(T0)}",DURATION=30.235\n` +
        `#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="${iso(T0)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="Amazon|2474283100495.0"\n` +
        `#EXT-X-DATERANGE:ID="quartile-1-0",CLASS="twitch-ad-quartile",START-DATE="${iso(T0)}",DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="0"\n#EXT-X-DISCONTINUITY\n` +
        '#EXT-X-TWITCH-PREFETCH:https://seg.test.hls.ttvnw.net/ad/1.ts\n#EXT-X-TWITCH-PREFETCH:https://seg.test.hls.ttvnw.net/ad/2.ts\n';
    const p = parseMedia(announced);
    assert.ok(p.announced && !hasAd(p));
    assert.deepEqual(p.prefetch.map((l) => l.split('/').pop()), ['prefetch0.ts']);
    assert.equal(dropAnnouncement(announced), plain);
    // back from an ad the prefetched ones are live again
    assert.equal(P(500, [['A', 5], ['L', 500, 3]], { prefetch: 2 }).prefetch.length, 2);
});

test('the announcement of an ad is taken out, the rest of the playlist stays', () => {
    const plain = playlist(100, [['L', 100, 5]]);
    const line = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-27T01:08:23.729Z",DURATION=30.235\n';
    const announced = plain.replace('#EXT-X-TWITCH-LIVE-SEQUENCE', line + '#EXT-X-TWITCH-LIVE-SEQUENCE');
    assert.ok(parseMedia(announced).announced);
    assert.equal(dropAnnouncement(announced), plain);
});

test('a mid-roll covered by a session of the same quality: same numbers, same files, no cut for the player', () => {
    const t = new Timeline();
    const player = new Map();
    t.note(take(player, playlist(500, [['L', 500, 15]])));
    // the ad starts after 517; the other session goes on
    const site = P(503, [['L', 503, 15], ['A', 2]]);
    t.add(0, site.segments.filter((s) => s.live !== null), '1080');
    t.add(0, P(505, [['L', 505, 15]], { tag: 'other' }).segments, '1080');
    const p = take(player, t.render(0, site));
    assert.ok(!hasAd(p) && !p.announced);
    assert.equal(player.get(517), 'site/517.ts');
    assert.equal(player.get(518), 'other/518.ts');
    assert.ok(p.segments.every((s) => !s.disc), 'one picture all the way');
});

test('back on the player\'s own stream after the ad, nothing is played twice although its clock is off', () => {
    const t = new Timeline();
    const player = new Map();
    t.note(take(player, playlist(500, [['L', 500, 15]])));
    let site = P(503, [['L', 503, 12], ['A', 3]]);
    t.add(0, site.segments.filter((s) => s.live !== null), '1080');
    t.add(0, P(505, [['L', 505, 15]], { tag: 'other' }).segments, '1080');
    take(player, t.render(0, site));
    // 16 ad segments later: live again from 531 on, while the other session has been played up to 532
    t.add(0, P(519, [['L', 519, 14]], { tag: 'other' }).segments, '1080');
    take(player, t.render(0, site));
    site = P(515, [['A', 16], ['L', 531, 4]]);
    t.add(0, liveTail(site), '1080');
    const p = take(player, t.render(0, site));
    assert.equal(p.segments.at(-1).live, 534);
    const files = [...player].sort((a, b) => a[0] - b[0]).map(([, f]) => Number(f.match(/(\d+)/)[1]));
    assert.deepEqual(files, Array.from({ length: files.length }, (_, i) => 500 + i), 'every segment once, in order');
});

test('a different picture is marked with a discontinuity on the way in and out', () => {
    const t = new Timeline();
    t.note(P(500, [['L', 500, 15]]));
    const site = P(500, [['L', 500, 15], ['A', 1]]);
    t.add(0, site.segments.filter((s) => s.live !== null), '1080');
    t.add(0, P(501, [['L', 501, 17]], { tag: 'mini' }).segments, '360');
    t.add(0, P(517, [['L', 517, 4]]).segments, '1080');
    const p = parseMedia(t.render(0, site));
    assert.deepEqual(p.segments.filter((s) => s.disc).map((s) => nameOf(s.url)), ['mini/515.ts', 'site/518.ts']);
});

test('an ad at the start: the stream starts on the other session under the broadcast\'s own numbers', () => {
    const t = new Timeline();
    t.add(0, P(900, [['L', 900, 15]], { tag: 'other', prefetch: 2 }).segments, '1080');
    const p = parseMedia(t.render(0, P(0, [['A', 4]]), { prefetch: ['#EXT-X-TWITCH-PREFETCH:https://x.test/1.ts'] }));
    assert.equal(p.mediaSeq, 900);
    assert.equal(p.segments[0].live, 900);
    assert.equal(p.prefetch.length, 1);
    // the player's own session counts from 0, its ads included: the numbers stay the ones already given out
    const site = P(17, [['L', 912, 15]]);
    t.add(0, site.segments, '1080');
    assert.equal(t.natural(0, site), false);
    const after = parseMedia(t.render(0, site));
    assert.equal(after.mediaSeq + after.segments.length - 1, 926);
});

test('the recording: starts with two pieces, goes on without gaps, and live joins near the edge', () => {
    const t = new Timeline();
    const player = new Map();
    t.note(take(player, playlist(500, [['L', 500, 15]])));
    const site = P(503, [['L', 503, 12], ['A', 3]]);
    const rec = (n) => parseArchive(archive(n), 'https://d1.cloudfront.net/abc/720p60/index-dvr.m3u8', '99');
    t.addArchive(0, rec(300), 'rec');
    let p = take(player, t.render(0, site));
    assert.deepEqual([515, 516].map((n) => player.get(n)), ['720p60/298.ts', '720p60/299.ts']);
    assert.ok(p.segments.at(-2).disc, 'the recording starts further back: a cut');
    assert.equal(p.targetDuration, 6, 'the player keeps polling often enough to notice the end of the ad');
    t.addArchive(0, rec(300), 'rec');
    t.addArchive(0, rec(302), 'rec');
    p = take(player, t.render(0, site));
    assert.deepEqual([517, 518].map((n) => player.get(n)), ['720p60/300.ts', '720p60/301.ts']);
    assert.ok(p.segments.slice(-3).every((s) => !s.disc));
    t.add(0, P(560, [['L', 560, 15]]).segments, '1080');
    p = take(player, t.render(0, site));
    assert.deepEqual([519, 520, 521].map((n) => player.get(n)), ['site/572.ts', 'site/573.ts', 'site/574.ts']);
    assert.ok(p.segments.at(-3).disc);
});

test('numbers the player used for prefetched segments are not given to anything else', () => {
    const t = new Timeline();
    t.note(P(500, [['L', 500, 15]], { prefetch: 2 })); // 515 and 516 may be loaded already
    const site = P(501, [['L', 501, 14], ['A', 1]]);
    t.addArchive(0, parseArchive(archive(300), 'https://d1.cloudfront.net/abc/c/index-dvr.m3u8', '99'), 'rec');
    const p = parseMedia(t.render(0, site));
    assert.equal(p.mediaSeq, 517, 'the recording starts behind them');
    assert.ok(p.segments[0].disc);
    // the next segments of the broadcast are what was prefetched: they keep their numbers
    const u = new Timeline();
    u.note(P(500, [['L', 500, 15]], { prefetch: 2 }));
    u.add(0, site.segments.filter((s) => s.live !== null), '1080');
    u.add(0, P(503, [['L', 503, 15]], { tag: 'other' }).segments, '1080');
    const q = parseMedia(u.render(0, site));
    assert.equal(q.mediaSeq + q.segments.length - 1, 517);
    assert.ok(q.segments.every((s) => !s.disc));
});

test('a player that is behind already is not sent back again: the recording goes on about where its video ends', () => {
    const rec = (n) => parseArchive(archive(n), 'https://d1.cloudfront.net/abc/c/index-dvr.m3u8', '99');
    const start = () => {
        const t = new Timeline();
        t.note(P(500, [['L', 500, 15]])); // 1000 s to 1030 s of the broadcast
        return t;
    };
    const site = P(501, [['L', 501, 14], ['A', 1]]);
    const names = (t) => parseMedia(t.render(0, site) || '').segments.map((s) => nameOf(s.url)).filter((f) => f.startsWith('c/'));
    const early = start();
    early.addArchive(0, rec(103), 'rec', false);
    assert.deepEqual(names(early), ['c/101.ts', 'c/102.ts']);
    const late = start();
    late.addArchive(0, rec(103), 'rec', true); // ends at 1030 s: nothing new in it yet
    assert.deepEqual(names(late), []);
    late.addArchive(0, rec(104), 'rec', true);
    assert.deepEqual(names(late), ['c/103.ts']);
    late.addArchive(0, rec(105), 'rec', true);
    assert.deepEqual(names(late), ['c/103.ts', 'c/104.ts']);
});

test('a quality change right at the start of the recording still tells the player about the cut', () => {
    const t = new Timeline();
    t.note(P(500, [['L', 500, 15]], { prefetch: 2 }));
    const site = P(501, [['L', 501, 14], ['A', 1]]);
    const rec = (q) => parseArchive(archive(300), `https://d1.cloudfront.net/abc/${q}/index-dvr.m3u8`, '99');
    t.addArchive(1, rec('720p60'), 'rec720');
    t.addArchive(2, rec('480p30'), 'rec480');
    for (const q of [1, 2]) assert.ok(parseMedia(t.render(q, site)).segments[0].disc);
});

test('a second break soon after the first gets the recording again, under new numbers', () => {
    const t = new Timeline();
    const rec = (n) => parseArchive(archive(n), 'https://d1.cloudfront.net/abc/c/index-dvr.m3u8', '99');
    const site = P(0, [['A', 3]]);
    t.addArchive(0, rec(300), 'rec');
    t.add(0, P(900, [['L', 900, 6]]).segments, '1080');
    const before = t.last;
    t.addArchive(0, rec(300), 'rec');
    assert.equal(t.last, before + 2);
    assert.ok(parseMedia(t.render(0, site)).segments.at(-2).disc);
});

test('a quality change during the recording goes on where the other quality was', () => {
    const t = new Timeline();
    const rec = (n, q) => parseArchive(archive(n), `https://d1.cloudfront.net/abc/${q}/index-dvr.m3u8`, '99');
    const site = P(0, [['A', 3]]);
    t.addArchive(3, rec(300, '360p30'), 'rec360');
    t.addArchive(3, rec(301, '360p30'), 'rec360');
    const low = parseMedia(t.render(3, site));
    t.addArchive(0, rec(301, 'chunked'), 'rec1080');
    const high = parseMedia(t.render(0, site));
    assert.deepEqual(high.segments.map((s) => s.disc), low.segments.map((s) => s.disc), 'the same cuts in every quality');
    const byNumber = (p) => new Map(p.segments.map((s, i) => [p.mediaSeq + i, nameOf(s.url).split('/')[1]]));
    const a = byNumber(low);
    const shared = [...byNumber(high)].filter(([n]) => a.has(n));
    assert.ok(shared.length >= 2);
    for (const [n, file] of shared) assert.equal(file, a.get(n), 'one number, one piece of the recording');
    // back on the first quality: the pieces it missed follow without a cut
    t.addArchive(0, rec(302, 'chunked'), 'rec1080');
    t.addArchive(3, rec(302, '360p30'), 'rec360');
    assert.ok(parseMedia(t.render(3, site)).segments.slice(1).every((s) => !s.disc));
});

test('an ad that nothing could cover is let through, and what comes after it runs on from its numbers', () => {
    const t = new Timeline();
    const player = new Map();
    t.note(take(player, playlist(0, [['A', 5]])));
    // a clean session is found now: it joins near the live edge behind the five ad segments
    t.add(0, P(900, [['L', 900, 15]], { tag: 'other' }).segments, '1080');
    const p = take(player, t.render(0, P(0, [['A', 6]])));
    assert.deepEqual([5, 6, 7].map((n) => player.get(n)), ['other/912.ts', 'other/913.ts', 'other/914.ts']);
    assert.ok(p.segments[0].disc);
});

test('a broadcast that starts counting over goes on, behind what the player has', () => {
    const t = new Timeline();
    t.add(0, P(9000, [['L', 9000, 15]]).segments, '1080');
    const site = P(0, [['L', 40, 15]]);
    t.add(0, site.segments, '1080');
    const p = parseMedia(t.render(0, site));
    assert.equal(nameOf(p.segments.at(-1).url), 'site/54.ts');
    assert.equal(p.mediaSeq + p.segments.length - 1, 9017);
    assert.ok(p.segments.at(-3).disc);
});

test('Twitch\'s own playlists are recognised once they match what the player has', () => {
    const t = new Timeline();
    t.note(P(500, [['L', 500, 15]]));
    const site = P(502, [['L', 502, 15]]);
    t.add(0, site.segments, '1080');
    assert.equal(t.natural(0, site), true);
});

test('a recording\'s playlist: only its end is read, addresses are complete, the init segment comes along', () => {
    const segs = parseArchive(archive(12000, { pdt: true, map: true }), 'https://d1.cloudfront.net/abc/chunked/index-dvr.m3u8', '7');
    assert.equal(segs.length, 6);
    assert.equal(segs.at(-1).url, 'https://d1.cloudfront.net/abc/chunked/11999.ts');
    assert.equal(segs.at(-1).pdtRaw, iso(T0 + 11999 * 10000));
    assert.equal(segs[0].map, '#EXT-X-MAP:URI="https://d1.cloudfront.net/abc/chunked/init-0.mp4"');
});

// a browser's buffer, as far as codecs go: an init segment of another codec than its type ends the playback
function browser() {
    const scope = {};
    scope.SourceBuffer = class {
        constructor(type) { this.type = type; this.changes = []; this.appended = 0; }
        changeType(type) { this.type = type; this.changes.push(type); }
        appendBuffer(data) {
            const text = Buffer.from(data.buffer || data, data.byteOffset || 0, data.byteLength).toString('latin1');
            const codec = { avcC: 'avc1', hvcC: 'hvc1', av1C: 'av01' }[/avcC|hvcC|av1C/.exec(text.startsWith('ftyp', 4) ? text : '')?.[0]];
            if (codec && !this.type.includes(codec)) throw new Error(`${codec} doesn't match SourceBuffer codecs`);
            this.appended++;
        }
    };
    scope.MediaSource = class { addSourceBuffer(type) { return new scope.SourceBuffer(type); } };
    followCodec(scope);
    return new scope.MediaSource();
}
const box = (name, ...parts) => {
    const body = Buffer.concat(parts.map((p) => Buffer.from(p)));
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 8);
    head.write(name, 4, 'latin1');
    return Buffer.concat([head, body]);
};
const initOf = (config) => Buffer.concat([box('ftyp', 'iso5'), box('moov', box('trak', box('esds', [0, 0])), box('trak', config, box('stts', Buffer.alloc(8))))]);
const AVC = initOf(box('avcC', [1, 0x4d, 0x40, 0x2a, 0xff]));
const HEVC = initOf(box('hvcC', [1, 1, 0x60]));
const AV1 = initOf(box('av1C', [0x81, 0x0c]));
const MEDIA = Buffer.concat([box('moof', 'x'), box('mdat', 'avcC')]);

test('a 1440p player gets H.264 in place of the ad and its own codec back afterwards', () => {
    for (const [own, type] of [[HEVC, 'video/mp4;codecs="hvc1.1.6.L153.90,mp4a.40.2"'], [AV1, 'video/mp4;codecs="av01.0.12M.08,mp4a.40.2"']]) {
        const buffer = browser().addSourceBuffer(type);
        for (const data of [own, MEDIA, AVC, MEDIA, AVC, MEDIA, own, MEDIA]) buffer.appendBuffer(data);
        assert.deepEqual(buffer.changes, ['video/mp4;codecs="avc1.4d402a,mp4a.40.2"', type]);
        assert.equal(buffer.appended, 8);
    }
});

test('the codec is followed from the first segment on, and in step with the player\'s own quality changes', () => {
    const type = 'video/mp4;codecs="hvc1.1.6.L153.90,mp4a.40.2"';
    const h264 = 'video/mp4;codecs="avc1.4D4020,mp4a.40.2"';
    const buffer = browser().addSourceBuffer(type);
    buffer.appendBuffer(AVC); // the stream starts with an ad
    buffer.changeType(h264); // the viewer picks 720p during it
    buffer.appendBuffer(AVC);
    buffer.changeType(type); // and 1440p again
    buffer.appendBuffer(AVC);
    buffer.appendBuffer(HEVC);
    assert.deepEqual(buffer.changes, ['video/mp4;codecs="avc1.4d402a,mp4a.40.2"', h264, type, 'video/mp4;codecs="avc1.4d402a,mp4a.40.2"', type]);
});

test('buffers whose codec stays the same are left alone, however the data comes', () => {
    const page = browser();
    const video = page.addSourceBuffer('video/mp4;codecs="avc1.4D402A,mp4a.40.2"');
    const padded = Buffer.concat([Buffer.alloc(5), AVC]);
    for (const data of [AVC, new Uint8Array(padded.buffer, padded.byteOffset + 5, AVC.length), new Uint8Array(AVC).buffer, MEDIA, Buffer.alloc(3)]) video.appendBuffer(data);
    const audio = page.addSourceBuffer('audio/mp4;codecs="mp4a.40.2"');
    audio.appendBuffer(initOf(box('esds', [0])));
    assert.deepEqual([video.changes, audio.changes, video.appended, audio.appended], [[], [], 5, 1]);
});

test('the closest quality is picked: never above what the player shows, the same codec if there is one', () => {
    const master = (rows) => '#EXTM3U\n' + rows.map(([res, codec, fps = 60]) => `#EXT-X-STREAM-INF:BANDWIDTH=1,${res ? `RESOLUTION=${res},` : ''}CODECS="${codec},mp4a.40.2",FRAME-RATE=${fps}.000\nhttps://m.test/${res || 'audio'}-${codec}.m3u8`).join('\n') + '\n';
    const list = parseMaster(master([['2560x1440', 'hev1.1'], ['1920x1080', 'hev1.1'], ['1920x1080', 'avc1.4D'], ['640x360', 'avc1.4D', 30], ['', 'mp4a.40.2']]));
    const pick = (height, video, fps = 60) => pickVariant(list, { height, video, fps })?.url.split('/').pop();
    assert.equal(pick(1080, 'avc1'), '1920x1080-avc1.4D.m3u8');
    assert.equal(pick(1080, 'hev1'), '1920x1080-hev1.1.m3u8');
    assert.equal(pick(1440, 'hev1'), '2560x1440-hev1.1.m3u8');
    assert.equal(pick(480, 'avc1'), '640x360-avc1.4D.m3u8');
    // 1440p is HEVC or AV1, and the sessions that are free of ads have it in H.264 only
    const tv = parseMaster(master([['1920x1080', 'avc1.4D'], ['1280x720', 'avc1.4D']]));
    assert.equal(pickVariant(tv, { height: 1440, video: 'hev1', fps: 60 }).url.split('/').pop(), '1920x1080-avc1.4D.m3u8');
    // the other way round a buffer can't follow
    const hevc = parseMaster(master([['1920x1080', 'hev1.1'], ['1280x720', 'avc1.4D']]));
    assert.equal(pickVariant(hevc, { height: 1080, video: 'avc1', fps: 60 }).url.split('/').pop(), '1280x720-avc1.4D.m3u8');
    assert.equal(pick(0, ''), 'audio-mp4a.40.2.m3u8');
});
