// node --test --test-force-exit tests/*.test.mjs    The playlist swap on playlists shaped like real captures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { parseMedia, blockAds } = createRequire(import.meta.url)('../chrome/swaplib.js')();

const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.parse('2026-12-15T22:21:00.000Z');

// seg: [startOffsetMs, durationSec, title]
function playlist(mediaSeq, segs, { ranges = [], prefetch = 0, tag = 'a' } = {}) {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${mediaSeq}`, `#EXT-X-TWITCH-LIVE-SEQUENCE:${mediaSeq}`, '#EXT-X-TWITCH-ELAPSED-SECS:1000.000', '#EXT-X-TWITCH-TOTAL-SECS:1030.000',
        `#EXT-X-DATERANGE:ID="playlist-session-1",CLASS="twitch-session",START-DATE="${iso(T0)}",END-ON-NEXT=YES`];
    for (const r of ranges) lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-${r}",CLASS="twitch-stitched-ad",START-DATE="${iso(T0 + r)}",DURATION=20.321`);
    let prevAd = false;
    segs.forEach(([off, dur, title], i) => {
        const ad = title !== 'live';
        if (ad !== prevAd && (ad || i > 0)) lines.push('#EXT-X-DISCONTINUITY');
        prevAd = ad;
        lines.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(T0 + off)}`, `#EXTINF:${dur.toFixed(3)},${title}`, `https://seg.test.hls.ttvnw.net/${tag}/${off}.ts`);
    });
    for (let i = 0; i < prefetch; i++) lines.push(`#EXT-X-TWITCH-PREFETCH:https://seg.test.hls.ttvnw.net/${tag}/prefetch${i}.ts`);
    return lines.join('\n') + '\n';
}
const regular = (from, count, title = 'live', dur = 2) => Array.from({ length: count }, (_, i) => [from + i * dur * 1000, dur, title]);
const seqs = (text) => { const p = parseMedia(text); return p.segments.map((_, i) => p.mediaSeq + i); };
const contiguous = (text) => seqs(text).every((n, i, a) => i === 0 || n === a[i - 1] + 1);

test('a playlist without ads is left exactly as it came while nothing was swapped', () => {
    const site = parseMedia(playlist(100, regular(0, 12)));
    assert.equal(blockAds({}, site, null), null);
});

test('an ad in the middle of a regular stream is replaced by the live stream, numbers run on, no ad markers left', () => {
    // 8 live segments, then 10 ad segments (20 s), as captured on gaules
    const siteText = playlist(68514, [...regular(0, 8), ...regular(16000, 7, 'Amazon|587')], { ranges: [16000] });
    const pbpText = playlist(68514, regular(0, 15), { tag: 'pbp', prefetch: 2 });
    const state = {};
    const out = blockAds(state, parseMedia(siteText), parseMedia(pbpText));
    assert.ok(out, 'swapped');
    assert.ok(!/Amazon|stitched-ad|quartile/.test(out.text), 'no ad left in what is served');
    assert.ok(contiguous(out.text));
    const p = parseMedia(out.text);
    assert.equal(p.segments.length, 15, 'the whole stretch is there');
    assert.ok(p.segments.slice(0, 8).every((s) => s.url.includes('/a/')), 'what was live stays the account\'s stream');
    assert.ok(p.segments.slice(8).every((s) => s.url.includes('/pbp/')), 'the break is the live stream');
    assert.equal(p.segments[8].disc, true, 'a discontinuity where the picture changes');
    assert.equal(p.segments[0].disc, false);
    assert.equal(p.mediaSeq, 68514, 'continues the numbers the player already has');
    assert.equal(p.prefetch.length, 2, 'the live stream\'s prefetch hints go along');
    assert.deepEqual(out.ads.map((a) => a.dur), [20.321]);
});

test('later polls of the same break keep the same numbers for the same segments', () => {
    const state = {};
    const poll = (siteSegs, pbpSegs, seq) => blockAds(state, parseMedia(playlist(seq, siteSegs, { ranges: [16000] })), parseMedia(playlist(seq, pbpSegs, { tag: 'pbp' })));
    const first = poll([...regular(0, 8), ...regular(16000, 5, 'Amazon|587')], regular(0, 13), 500);
    const second = poll([...regular(4000, 6), ...regular(16000, 9, 'Amazon|587')], regular(4000, 15), 502);
    const a = parseMedia(first.text);
    const b = parseMedia(second.text);
    const byTime = (p) => new Map(p.segments.map((s, i) => [s.pdtRaw, p.mediaSeq + i]));
    const ma = byTime(a);
    for (const [t, n] of byTime(b)) if (ma.has(t)) assert.equal(n, ma.get(t), 'segment at ' + t);
    assert.ok(contiguous(second.text));
});

test('a segment keeps the URL it was first served under when Twitch re-signs the live stream\'s URLs', () => {
    const state = {};
    const poll = (pbpTag, siteSegs, pbpSegs, seq) => blockAds(state, parseMedia(playlist(seq, siteSegs, { ranges: [16000] })), parseMedia(playlist(seq, pbpSegs, { tag: pbpTag })));
    const first = poll('pbp1', [...regular(0, 8), ...regular(16000, 5, 'Amazon|587')], regular(0, 13), 500);
    const second = poll('pbp2', [...regular(2000, 7), ...regular(16000, 8, 'Amazon|587')], regular(2000, 14), 501);
    const urls = (text) => { const p = parseMedia(text); return new Map(p.segments.map((s, i) => [p.mediaSeq + i, s.url])); };
    const ua = urls(first.text);
    let shared = 0;
    for (const [n, u] of urls(second.text)) if (ua.has(n)) { shared++; assert.equal(u, ua.get(n), 'segment ' + n); }
    assert.ok(shared > 5, 'the polls overlap');
    assert.ok([...urls(second.text).values()].some((u) => u.includes('/pbp2/')), 'new segments come under the new URLs');
});

test('after the break the account\'s live segments continue the numbers and are served numbered', () => {
    const state = {};
    blockAds(state, parseMedia(playlist(500, [...regular(0, 8), ...regular(16000, 7, 'Amazon|1')], { ranges: [16000] })), parseMedia(playlist(500, regular(0, 15), { tag: 'pbp' })));
    // the break is over: ad segments in the middle, live again at the end
    const site = playlist(500, [...regular(4000, 6), ...regular(16000, 5, 'Amazon|1'), ...regular(26000, 6)], { ranges: [16000] });
    const pbp = playlist(502, regular(4000, 15), { tag: 'pbp' });
    const mid = blockAds(state, parseMedia(site), parseMedia(pbp));
    assert.ok(contiguous(mid.text));
    // and now a plain live playlist, no ad in it
    const live = playlist(520, regular(28000, 12));
    const after = blockAds(state, parseMedia(live), null);
    assert.ok(after, 'still renumbered once the stream has been swapped');
    assert.ok(contiguous(after.text));
    const known = parseMedia(mid.text);
    const lastKnown = known.mediaSeq + known.segments.length - 1;
    const p = parseMedia(after.text);
    const overlap = p.segments.findIndex((s) => known.segments.some((k) => k.pdtRaw === s.pdtRaw));
    if (overlap >= 0) assert.equal(p.mediaSeq + overlap, known.mediaSeq + known.segments.findIndex((k) => k.pdtRaw === p.segments[overlap].pdtRaw));
    assert.ok(p.mediaSeq + p.segments.length - 1 > lastKnown, 'new segments get new numbers');
});

test('a preroll at the start of a session (the playlist is only ad, numbered from 0) is covered by the live stream', () => {
    const siteText = playlist(0, regular(6907, 10, 'Amazon|580', 2.002), { ranges: [6907] });
    const pbpText = playlist(63865, [[0, 1.434, 'live'], [1434, 2, 'live'], [3434, 2, 'live'], [5434, 2.066, 'live'], [7500, 2, 'live'], [9500, 2, 'live'], [11500, 1.917, 'live'], [13417, 2.817, 'live'], [16234, 1.283, 'live'], [17517, 2, 'live'], [19517, 1.167, 'live']], { tag: 'pbp' });
    const out = blockAds({}, parseMedia(siteText), parseMedia(pbpText));
    assert.ok(out);
    assert.ok(contiguous(out.text));
    const p = parseMedia(out.text);
    assert.ok(p.segments.every((s) => s.url.includes('/pbp/')));
    assert.ok(Date.parse(p.segments[0].pdtRaw) + p.segments[0].dur * 1000 > T0 + 6907, 'starts where the ad would have');
    assert.ok(!/Amazon/.test(out.text));
});

test('a preroll that went out as ad first and is swapped later runs on from the numbers the player already has, after a discontinuity', () => {
    const state = {};
    const first = playlist(0, regular(0, 3, 'Amazon|1'), { tag: 'ad1' });
    assert.equal(blockAds(state, parseMedia(first), null), null, 'live stream not ready: the ad goes out as it is');
    const out = blockAds(state, parseMedia(playlist(0, regular(0, 5, 'Amazon|1'), { tag: 'ad1' })), parseMedia(playlist(900, regular(0, 8), { tag: 'pbp' })));
    assert.ok(out && out.swapped);
    assert.ok(parseMedia(out.text).mediaSeq >= 3, 'numbers 0-2 were sent as ad already');
    assert.ok(contiguous(out.text));
    const lines = out.text.split('\n');
    const firstSeg = lines.findIndex((l) => l.startsWith('https://'));
    assert.ok(lines.slice(0, firstSeg).includes('#EXT-X-DISCONTINUITY'), 'the player is told the timeline changed');
    // later polls keep the tag for as long as that segment is in the playlist
    const again = blockAds(state, parseMedia(playlist(0, regular(0, 6, 'Amazon|1'), { tag: 'ad1' })), parseMedia(playlist(900, regular(0, 9), { tag: 'pbp' })));
    assert.ok(again.text.includes('#EXT-X-DISCONTINUITY'));
    assert.equal(parseMedia(again.text).mediaSeq, parseMedia(out.text).mediaSeq, 'same numbers for the same segments');
    // once it has scrolled out, the tag is gone with it
    const later = blockAds(state, parseMedia(playlist(0, regular(0, 8, 'Amazon|1'), { tag: 'ad1' })), parseMedia(playlist(901, regular(4000, 8), { tag: 'pbp' })));
    assert.ok(!later.text.includes('#EXT-X-DISCONTINUITY'));
});

test('a break the live stream has not caught up with yet is held back, never shown', () => {
    const site = playlist(10, [...regular(0, 4), ...regular(8000, 4, 'Amazon|1')], { ranges: [8000] });
    const behind = playlist(10, regular(-40000, 10), { tag: 'pbp' });
    const out = blockAds({}, parseMedia(site), parseMedia(behind));
    assert.ok(out);
    assert.ok(!/Amazon|stitched-ad/.test(out.text));
    assert.equal(parseMedia(out.text).segments.length, 4, 'only the live part before the break');
    // when only ad is there, there is nothing else to serve
    assert.equal(blockAds({}, parseMedia(playlist(0, regular(0, 6, 'Amazon|1'), { ranges: [0] })), parseMedia(behind)), null);
});

test('an ad that is over and older than what the live stream keeps is left out, with a discontinuity where it was', () => {
    // 5 ad segments, then 8 live ones; the live stream only goes back to the first live segment
    const siteText = playlist(0, [...regular(0, 5, 'DCM|1'), ...regular(10000, 8, 'live')], { ranges: [0], tag: 'site' });
    const pbpText = playlist(500, regular(10800, 10), { tag: 'pbp' });
    const out = blockAds({}, parseMedia(siteText), parseMedia(pbpText));
    assert.ok(out, 'not served as it is');
    assert.ok(!/DCM|stitched-ad/.test(out.text));
    assert.ok(contiguous(out.text));
    const lines = out.text.split('\n');
    const first = lines.findIndex((l) => l.includes('/site/10000.ts'));
    assert.ok(lines.slice(0, first).includes('#EXT-X-DISCONTINUITY'));
});

test('fMP4 streams: each stream\'s init segment is declared where its segments start, after the discontinuity', () => {
    const map = (name) => `#EXT-X-MAP:URI="https://seg.test.hls.ttvnw.net/${name}.mp4"`;
    // the init segment sits at the top of each playlist, as Twitch sends it
    const siteText = playlist(10, [...regular(0, 6), ...regular(12000, 6, 'Amazon|1')], { ranges: [12000], tag: 'site' }).replace('#EXT-X-MEDIA-SEQUENCE:10', `#EXT-X-MEDIA-SEQUENCE:10\n${map('site-init')}`);
    const pbpText = playlist(10, regular(0, 15), { tag: 'pbp' }).replace('#EXT-X-MEDIA-SEQUENCE:10', `#EXT-X-MEDIA-SEQUENCE:10\n${map('pbp-init')}`);
    const out = blockAds({}, parseMedia(siteText), parseMedia(pbpText));
    assert.ok(out);
    const lines = out.text.split('\n');
    const at = (needle) => lines.findIndex((l) => l.includes(needle));
    assert.ok(at('site-init') >= 0 && at('site-init') < at('/site/0.ts'), 'the account\'s init segment comes first');
    const firstPbp = at('/pbp/12000.ts');
    const pbpInit = at('pbp-init');
    assert.ok(pbpInit > at('/site/10000.ts') && pbpInit < firstPbp, 'the live stream\'s init segment sits before its first segment');
    assert.equal(lines[pbpInit - 1], '#EXT-X-DISCONTINUITY', 'right after the discontinuity');
    assert.equal(lines.filter((l) => l.startsWith('#EXT-X-MAP')).length, 2, 'declared once per stream');
});
