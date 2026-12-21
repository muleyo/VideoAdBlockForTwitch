// The ad swap: while the player's playlist carries an ad, the matching stretch of the same stream's picture-by-picture playlist
// (360p, no ads) is put in its place.
//
// Both playlists describe the same broadcast, so segments are matched by EXT-X-PROGRAM-DATE-TIME. Everything handed to the
// player is numbered here (Aligner), keyed by that time, so the numbers stay continuous across the switch to the 360p segments,
// the switch back, and different qualities of the same stream.
//
// A plain function, not a module: worker.js and inject.js stringify it into the player's web worker, and the tests require it.
function ttvAdblockSwapLib() {
    'use strict';
    const KEEP_RANGES = new Set(['timestamp', 'twitch-session', 'twitch-trigger', 'twitch-assignment']);
    const GRANULE_MS = 25;
    const COVERED_MS = 150; // a segment that adds less than this beyond what was already served is a duplicate
    const SERVED_KEEP = 150; // segments back that keep the URL they were first sent under, far more than a playlist window
    // a copy that owns its characters: a slice of a playlist line keeps the whole playlist text alive, and these are kept for minutes
    const own = (s) => (typeof s === 'string' ? JSON.parse(JSON.stringify(s)) : s);

    const isAdSegment = (s) => !!s.title && s.title.toLowerCase() !== 'live';

    function parseMedia(text) {
        const out = { mediaSeq: 0, targetDuration: null, version: null, elapsed: null, total: null, segments: [], dateranges: [], prefetch: [] };
        let pdtRaw = null;
        let map = null; // the init segment line in force for the segments that follow (fMP4 streams)
        let extinf = null;
        let disc = false;
        for (const raw of text.split('\n')) {
            const l = raw.replace(/\r$/, '');
            if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) out.mediaSeq = Number(l.slice(22)) || 0;
            else if (l.startsWith('#EXT-X-TARGETDURATION:')) out.targetDuration = Number(l.slice(22)) || null;
            else if (l.startsWith('#EXT-X-VERSION:')) out.version = l.slice(15);
            else if (l.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) out.elapsed = l;
            else if (l.startsWith('#EXT-X-TWITCH-TOTAL-SECS:')) out.total = l;
            else if (l.startsWith('#EXT-X-MAP:')) map = l;
            else if (l.startsWith('#EXT-X-DATERANGE:')) out.dateranges.push({ raw: l, cls: l.match(/CLASS="([^"]*)"/)?.[1] || '', id: l.match(/ID="([^"]*)"/)?.[1] || '', dur: Number(l.match(/DURATION=([\d.]+)/)?.[1]) || 0 });
            else if (l === '#EXT-X-DISCONTINUITY') disc = true;
            else if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) pdtRaw = l.slice(25);
            else if (l.startsWith('#EXTINF:')) extinf = l.slice(8);
            else if (l.startsWith('#EXT-X-TWITCH-PREFETCH:')) out.prefetch.push(l);
            else if (l && !l.startsWith('#') && extinf !== null) {
                const comma = extinf.indexOf(',');
                const prev = out.segments[out.segments.length - 1];
                let pdt = pdtRaw ? Date.parse(pdtRaw) : NaN;
                let pdtLine = pdtRaw;
                if (Number.isNaN(pdt) && prev && Number.isFinite(prev.pdt)) {
                    pdt = prev.pdt + prev.dur * 1000;
                    pdtLine = new Date(pdt).toISOString();
                }
                out.segments.push({ url: l, dur: parseFloat(extinf) || 0, title: comma < 0 ? '' : extinf.slice(comma + 1), pdt: Number.isNaN(pdt) ? null : pdt, pdtRaw: pdtLine, disc, map });
                pdtRaw = null;
                extinf = null;
                disc = false;
            }
        }
        return out;
    }

    const hasAd = (p) => p.segments.some(isAdSegment);

    // Picks the PBP segments that cover the stretches where the account's playlist has ads. null: not possible, serve it as it is.
    function swapAds(site, pbp) {
        if (!hasAd(site) || !pbp.segments.length) return null;
        if (site.segments.some((s) => s.pdt === null) || pbp.segments.some((s) => s.pdt === null)) return null;
        const out = [];
        const segs = site.segments;
        let i = 0;
        while (i < segs.length) {
            if (!isAdSegment(segs[i])) { out.push({ ...segs[i], src: 'site' }); i++; continue; }
            let j = i;
            while (j < segs.length && isAdSegment(segs[j])) j++;
            const t0 = segs[i].pdt;
            const t1 = segs[j - 1].pdt + segs[j - 1].dur * 1000;
            const toEdge = j === segs.length; // the break is still on: everything the live stream has
            for (const p of pbp.segments) {
                if (p.pdt + p.dur * 1000 <= t0 + 50) continue;
                if (!toEdge && p.pdt >= t1 - 50) break;
                out.push({ ...p, src: 'pbp' });
            }
            // what the live stream doesn't have (yet, or no longer) is left out: the player waits a poll for it, never shows the ad
            i = j;
        }
        // only ad and nothing to show in its place (a preroll the live stream is behind): the ad is all there is
        if (!out.length) return null;
        return out;
    }

    class Aligner {
        constructor() {
            this.nums = new Map(); // time granule -> number
            this.dropped = new Set();
            this.served = new Map(); // number -> { url, map } as first sent to the player
            this.next = null;
            this.lastEnd = -Infinity;
        }

        key(pdt) { return Math.round(pdt / GRANULE_MS); }

        find(map, pdt) {
            const k = this.key(pdt);
            for (const d of [0, -1, 1]) if (map.has(k + d)) return k + d;
            return null;
        }

        // Continues from what the player already got: the account's own numbers for its live segments.
        seed(site) {
            let max = null;
            site.segments.forEach((s, i) => {
                if (isAdSegment(s) || s.pdt === null) return;
                const n = site.mediaSeq + i;
                this.nums.set(this.key(s.pdt), n);
                this.lastEnd = Math.max(this.lastEnd, s.pdt + s.dur * 1000);
                if (max === null || n > max) max = n;
            });
            this.next = max === null ? site.mediaSeq : max + 1;
        }

        // A number for every segment, in the order given; null for the ones a number already served covers.
        number(segs) {
            const result = [];
            for (const s of segs) {
                if (s.pdt === null) { result.push(null); continue; }
                const hit = this.find(this.nums, s.pdt);
                if (hit !== null) { result.push(this.nums.get(hit)); continue; }
                if (this.find(this.dropped, s.pdt) !== null) { result.push(null); continue; }
                const end = s.pdt + s.dur * 1000;
                if (end - this.lastEnd < COVERED_MS) { this.dropped.add(this.key(s.pdt)); result.push(null); continue; }
                const n = this.next++;
                this.nums.set(this.key(s.pdt), n);
                this.lastEnd = Math.max(this.lastEnd, end);
                result.push(n);
            }
            // forget what is long gone
            if (this.nums.size > 600) {
                const cutoff = this.lastEnd / GRANULE_MS - 600 * 1000 / GRANULE_MS;
                for (const k of this.nums.keys()) if (k < cutoff) this.nums.delete(k);
                for (const k of this.dropped) if (k < cutoff) this.dropped.delete(k);
            }
            return result;
        }
    }

    // Writes the playlist for segments that already carry their number (seq). The numbers have to run on without gaps: anything
    // before a gap is left out, the player starts from the live edge anyway.
    function render(site, pbp, segs) {
        let from = 0;
        for (let i = 1; i < segs.length; i++) if (segs[i].seq !== segs[i - 1].seq + 1) from = i;
        const list = segs.slice(from);
        if (!list.length) return null;
        const td = Math.max(site.targetDuration || 0, pbp?.targetDuration || 0, ...list.map((s) => Math.ceil(s.dur)));
        const lines = ['#EXTM3U', `#EXT-X-VERSION:${site.version || '3'}`, `#EXT-X-TARGETDURATION:${td}`, `#EXT-X-MEDIA-SEQUENCE:${list[0].seq}`, `#EXT-X-TWITCH-LIVE-SEQUENCE:${list[0].seq}`];
        if (site.elapsed) lines.push(site.elapsed);
        if (site.total) lines.push(site.total);
        for (const r of site.dateranges) if (KEEP_RANGES.has(r.cls)) lines.push(r.raw);
        let curMap = null;
        list.forEach((s, i) => {
            const prev = list[i - 1];
            // a source switch, or a hole where an ad was left out
            const switched = i > 0 && (s.src !== prev.src || (s.pdt !== null && prev.pdt !== null && s.pdt - (prev.pdt + prev.dur * 1000) > 300));
            if (switched || s.forceDisc || (i === 0 && s.disc && s.src === 'site')) lines.push('#EXT-X-DISCONTINUITY');
            // each stream has its own init segment: declare it when it changes, after the discontinuity
            if (s.map && s.map !== curMap) { lines.push(s.map); curMap = s.map; }
            if (s.pdtRaw) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${s.pdtRaw}`);
            lines.push(`#EXTINF:${s.dur.toFixed(3)},${s.title}`, s.url);
        });
        const last = list[list.length - 1];
        lines.push(...(last.src === 'pbp' ? pbp?.prefetch || [] : site.prefetch));
        return lines.join('\n') + '\n';
    }

    // Everything BLOCK_ADS does to one playlist of the account's session (both arguments parsed; pbp is only needed when the site
    // playlist has an ad). Returns { text, ads } with the ad blocks that were covered, or null when the playlist goes out untouched.
    function blockAds(state, site, pbp) {
        if (!site.segments.length) return null;
        const ad = hasAd(site);
        if (!ad && !state.aligner) return null; // nothing was ever swapped on this stream: leave playlists exactly as Twitch sent them
        const merged = ad && pbp ? swapAds(site, pbp) : null;
        if (ad && !merged) {
            // the player keeps this one's numbers: whatever is swapped in later has to run on from them, not reuse them
            state.sentTo = Math.max(state.sentTo ?? 0, site.mediaSeq + site.segments.length);
            return null;
        }
        if (!state.aligner) {
            state.aligner = new Aligner();
            state.aligner.seed(site);
        }
        if (state.sentTo != null) {
            state.aligner.next = Math.max(state.aligner.next, state.sentTo);
            state.discAt = state.aligner.next; // the ad the player already has and the stream after it share no timeline
            state.sentTo = null;
        }
        const list = merged || site.segments.map((s) => ({ ...s, src: 'site' }));
        const nums = state.aligner.number(list);
        const numbered = list.map((s, i) => ({ ...s, seq: nums[i], forceDisc: nums[i] !== null && nums[i] === state.discAt })).filter((s) => s.seq !== null);
        // Twitch re-signs the picture-by-picture URLs now and then; the player gets each segment under the URL it first saw, so it never fetches one twice
        for (const s of numbered) {
            const first = state.aligner.served.get(s.seq);
            if (first) { s.url = first.url; s.map = first.map; } else state.aligner.served.set(s.seq, { url: own(s.url), map: own(s.map) });
        }
        for (const n of state.aligner.served.keys()) { if (n >= state.aligner.next - SERVED_KEEP) break; state.aligner.served.delete(n); }
        const text = render(site, pbp, numbered);
        if (!text) {
            state.sentTo = Math.max(state.sentTo ?? 0, site.mediaSeq + site.segments.length);
            return null;
        }
        const covered = merged ? site.dateranges.filter((r) => r.cls === 'twitch-stitched-ad') : [];
        const adSecs = site.segments.reduce((t, s) => t + (isAdSegment(s) ? s.dur : 0), 0);
        // swapped: the live stream is on, whether or not Twitch marked the break (a preroll often has no marker)
        return { text, swapped: !!merged, adSecs, ads: covered.map((r) => ({ id: r.id, dur: r.dur })) };
    }

    // client-side ad breaks ("twitch-maf-ad": the player fetches the ad itself, the segments stay live) are dropped: they only stall the player
    const dropMaf = (text) => (text.includes('twitch-maf-ad') ? text.split('\n').filter((l) => !/^#EXT-X-DATERANGE:.*CLASS="twitch-maf-ad"/.test(l)).join('\n') : text);

    return { isAdSegment, parseMedia, hasAd, swapAds, Aligner, render, blockAds, dropMaf };
}
if (typeof module !== 'undefined') module.exports = ttvAdblockSwapLib;
