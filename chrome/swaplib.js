// Rewrites playlists for the ad swap; a plain function, because inject.js stringifies it into the player's web worker.
function ttvAdblockSwapLib() {
    'use strict';
    // segments are matched by EXT-X-TWITCH-LIVE-SEQUENCE, the same file in every session; times drift by the odd length of each ad
    const KEEP_RANGES = new Set(['timestamp', 'twitch-session', 'twitch-trigger', 'twitch-assignment']);
    const WINDOW_SECS = 30; // how much of what was already sent stays listed
    const EDGE = 3; // segments behind the newest one to join the live stream at
    const RESTART = 20; // further back than any session lags
    const ARCHIVE_START = 2; // the recording comes in 10 s pieces: two of them carry the player to the next one
    const AD_RANGE = /CLASS="twitch-(?:stitched-ad|ad-quartile)"|X-TV-TWITCH-STREAM-SOURCE="(?!live")/;
    // a copy that owns its characters: a slice of a playlist line keeps the whole playlist text alive, and these are kept for minutes
    const own = (s) => (typeof s === 'string' ? JSON.parse(JSON.stringify(s)) : s);

    function parseMedia(text) {
        const out = { mediaSeq: 0, targetDuration: null, version: null, elapsed: null, total: null, segments: [], dateranges: [], prefetch: [] };
        let pdtRaw = null;
        let map = null; // the init segment line in force for the segments that follow (fMP4 streams)
        let extinf = null;
        let disc = false;
        let live = null; // the broadcast's number of the next live segment; the tag comes again after every ad
        let marked = false;
        let adNext = false; // what follows in the list is the ad's: an announced one has its first pieces among the prefetched already
        for (const raw of text.split('\n')) {
            const l = raw.replace(/\r$/, '');
            if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) out.mediaSeq = Number(l.slice(22)) || 0;
            else if (l.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) { live = Number(l.slice(28)) || null; adNext = false; }
            else if (l.startsWith('#EXT-X-TARGETDURATION:')) out.targetDuration = Number(l.slice(22)) || null;
            else if (l.startsWith('#EXT-X-VERSION:')) out.version = l.slice(15);
            else if (l.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) out.elapsed = l;
            else if (l.startsWith('#EXT-X-TWITCH-TOTAL-SECS:')) out.total = l;
            else if (l.startsWith('#EXT-X-MAP:')) map = l;
            else if (l.startsWith('#EXT-X-DATERANGE:')) {
                const cls = l.match(/CLASS="([^"]*)"/)?.[1] || '';
                out.dateranges.push({ raw: l, cls, id: l.match(/ID="([^"]*)"/)?.[1] || '', dur: Number(l.match(/DURATION=([\d.]+)/)?.[1]) || 0 });
                if (AD_RANGE.test(l)) marked = adNext = true;
                else if (cls === 'twitch-stream-source') adNext = false;
            } else if (l === '#EXT-X-DISCONTINUITY') disc = true;
            else if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) pdtRaw = l.slice(25);
            else if (l.startsWith('#EXTINF:')) extinf = l.slice(8);
            else if (l.startsWith('#EXT-X-TWITCH-PREFETCH:')) { if (!adNext) out.prefetch.push(l); }
            else if (l && !l.startsWith('#') && extinf !== null) {
                const comma = extinf.indexOf(',');
                out.segments.push({ url: l, dur: parseFloat(extinf) || 0, title: comma < 0 ? '' : extinf.slice(comma + 1).trim(), pdtRaw, disc, map, live, ad: false });
                if (live !== null) live++;
                pdtRaw = null;
                extinf = null;
                disc = false;
            }
        }
        // reruns can carry titles of their own: a foreign title is an ad when the playlist says so or it looks like an ad's ("Amazon|123")
        let prev = null;
        let at = out.elapsed ? Number(out.elapsed.slice(27)) : NaN;
        for (const s of out.segments) {
            at += s.dur;
            s.at = at; // seconds into the broadcast where it ends, the same clock as the recording's
            s.ad = !!s.title && s.title.toLowerCase() !== 'live' && (marked || s.title.includes('|'));
            if (s.ad) s.live = null;
            else if (prev && prev.ad) s.disc = false; // the cut out of an ad, not one in the broadcast
            prev = s;
        }
        out.announced = marked;
        out.ended = text.includes('#EXT-X-ENDLIST');
        return out;
    }

    const hasAd = (p) => p.segments.some((s) => s.ad);
    const liveSource = (p) => p.dateranges.findLast((r) => r.cls === 'twitch-stream-source' && r.raw.includes('STREAM-SOURCE="live"'))?.raw || '';

    // the live segments behind the last ad: the break is over once there are a few
    function liveTail(p) {
        let i = p.segments.length;
        while (i > 0 && !p.segments[i - 1].ad) i--;
        return p.segments.slice(i);
    }

    // The end of a recording's playlist. It lists the whole broadcast, so only the last lines are looked at.
    function parseArchive(text, base, id, count = 6) {
        const maps = text.lastIndexOf('#EXT-X-MAP:');
        const map = maps < 0 ? null : text.slice(maps, text.indexOf('\n', maps)).replace(/URI="([^"]+)"/, (m, u) => `URI="${new URL(u, base).href}"`);
        const lines = text.slice(-count * 400).split('\n');
        const segs = [];
        const total = text.indexOf('#EXT-X-TWITCH-TOTAL-SECS:');
        let at = total < 0 ? NaN : parseFloat(text.slice(total + 25, total + 45));
        let dur = null;
        let pdtRaw = null;
        let disc = false;
        for (const l of lines) {
            if (l.startsWith('#EXTINF:')) dur = parseFloat(l.slice(8)) || 0;
            else if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) pdtRaw = l.slice(25).trim();
            else if (l === '#EXT-X-DISCONTINUITY') disc = true;
            else if (l && !l.startsWith('#') && dur !== null) {
                segs.push({ url: new URL(l.trim(), base).href, dur, title: 'live', pdtRaw, disc, map, live: null, ad: false, archive: `${id}/${l.trim()}` });
                dur = null;
                pdtRaw = null;
                disc = false;
            }
        }
        for (let i = segs.length - 1; i >= 0; i--) { segs[i].at = at; at -= segs[i].dur; }
        return segs.slice(-count);
    }

    const keyOf = (s) => (s.live !== null ? 'L' + s.live : s.archive ? 'V' + s.archive : 'A' + s.pdtRaw + s.title);

    // What one player was given, over all its qualities: every segment keeps one number, new ones get the next.
    class Timeline {
        constructor() {
            this.nums = new Map(); // segment key -> number
            this.cuts = new Set(); // numbers that don't continue the one before them, in every quality
            this.last = null; // highest number given out
            this.tip = null; // key and live number of the segment that has it
            this.maxLive = -1; // newest segment of the broadcast given out
            this.at = -Infinity; // how far into the broadcast the player was given video
            this.lastKind = null; // 'live', 'archive' or 'ad': what the newest number is
            this.adFrom = 0; // where the newest stretch of ads begins
            this.ahead = 0; // segments the player may have fetched beyond that already (EXT-X-TWITCH-PREFETCH); it counts them on
            this.run = 0; // which stretch of the recording this is
            this.sent = new Map(); // quality -> the segments listed last
            this.active = false; // false while the player has Twitch's own playlists and numbers
        }

        // a playlist that goes out as Twitch sent it
        note(site) {
            site.segments.forEach((s, i) => {
                const n = site.mediaSeq + i;
                this.nums.set(own(keyOf(s)), n);
                if (s.ad && this.lastKind !== 'ad') this.adFrom = n;
                if (this.last === null || n >= this.last) { this.last = n; this.lastKind = s.ad ? 'ad' : 'live'; this.tip = { key: own(keyOf(s)), live: s.live }; }
                if (s.live !== null && s.live > this.maxLive) this.maxLive = s.live;
                if (s.live !== null && s.at > this.at) this.at = s.at;
            });
            this.ahead = site.prefetch.length;
            this.prune();
        }

        prune() {
            if (this.nums.size < 400) return;
            for (const k of this.nums.keys()) { if (this.nums.size <= 200) break; this.nums.delete(k); }
            for (const n of this.cuts) if (n < this.last - 200) this.cuts.delete(n);
        }

        // Lists segs for a quality, behind what it already has. sig tells pictures of different kinds apart (size, codec, source).
        add(quality, segs, sig) {
            this.active = true;
            let list = this.sent.get(quality);
            if (!list) { list = []; this.sent.set(quality, list); }
            const newest = segs[segs.length - 1];
            if (!newest) return;
            // the broadcast started counting over: by the old count nothing would ever be new again
            if (newest.live !== null && newest.live < this.maxLive - RESTART) {
                this.nums.clear();
                this.maxLive = newest.live - EDGE;
            }
            // from an ad or the recording back to live: join near the edge, not at the start of the list
            if (this.lastKind !== null && this.lastKind !== 'live' && newest.live !== null && !this.nums.has(keyOf(newest))) this.maxLive = Math.max(this.maxLive, newest.live - EDGE);
            segs.forEach((s, i) => {
                const key = keyOf(s);
                let n = this.nums.get(key);
                let tip = null;
                if (n === undefined) {
                    if (s.live !== null && s.live <= this.maxLive) return; // passed already, in another form
                    tip = this.tip;
                    if (tip && !(s.live !== null && tip.live !== null && s.live === tip.live + 1)) {
                        // not what the prefetched segments were: their numbers are used up, the player would take this one as loaded
                        this.last += this.ahead;
                        this.ahead = 0;
                    }
                    this.ahead = Math.max(0, this.ahead - 1);
                    n = this.last === null ? s.live ?? 0 : this.last + 1;
                    this.nums.set(own(key), n);
                    this.last = n;
                    this.tip = { key: own(key), live: s.live };
                    if (s.ad && this.lastKind !== 'ad') this.adFrom = n;
                    this.lastKind = s.ad ? 'ad' : s.archive ? 'archive' : 'live';
                    if (s.live !== null) this.maxLive = s.live;
                    if (!s.ad && s.at > this.at) this.at = s.at;
                }
                const prev = list[list.length - 1];
                if (prev && n <= prev.n) return;
                if (prev && n !== prev.n + 1) list.length = 0;
                // the same picture and the next segment of the broadcast: nothing the player has to be told about
                const follows = (p) => (s.live !== null ? p.live !== null && s.live === p.live + 1 : i > 0 && keyOf(segs[i - 1]) === p.key);
                if (tip && !follows(tip)) this.cuts.add(n);
                const cut = this.cuts.has(n) || (!!prev && prev.sig !== sig);
                list.push({ n, key: own(key), sig, live: s.live, url: own(s.url), dur: s.dur, title: own(s.title), pdtRaw: own(s.pdtRaw), map: own(s.map), disc: s.disc || cut });
            });
            let secs = 0;
            let from = list.length;
            while (from > 0 && (secs < WINDOW_SECS || list.length - from < 3)) secs += list[--from].dur;
            if (from) list.splice(0, from);
            this.prune();
        }

        // The recording: goes on where it was; else starts a few pieces back, or (onward) at the piece closest to the end of what was given.
        addArchive(quality, segs, sig, onward = false, back = ARCHIVE_START) {
            const again = this.lastKind === 'archive';
            if (!again && onward && Number.isFinite(this.at)) {
                segs = segs.filter((s) => !(s.at - s.dur / 2 <= this.at));
                if (!segs.length) return;
            }
            if (!again) this.run++;
            const mine = segs.map((s) => ({ ...s, archive: `${this.run}/${s.archive}` }));
            // from the first piece already given on: a quality the player just switched to gets the ones the other one had
            const at = again ? mine.findIndex((s) => this.nums.has(keyOf(s))) : -1;
            this.add(quality, at < 0 ? mine.slice(-back) : mine.slice(at), sig);
        }

        // The ad, when there is nothing else: only its newest pieces, or the player would play the past half minute of ads after the break.
        addAd(quality, segs, sig) {
            // an earlier stretch of this break can still be listed, with something else given out in between
            const at = this.lastKind === 'ad' ? segs.findIndex((s) => s.ad && this.nums.get(keyOf(s)) >= this.adFrom) : -1;
            this.add(quality, segs.slice(at < 0 ? -EDGE : at), sig);
        }

        // true when Twitch's own numbers and files are what the player has
        natural(quality, site) {
            const list = this.sent.get(quality);
            const byNum = new Map(list ? list.map((e) => [e.n, e.url]) : []);
            return site.segments.every((s, i) => {
                const n = site.mediaSeq + i;
                return this.nums.get(keyOf(s)) === n && (!byNum.has(n) || byNum.get(n) === s.url);
            });
        }

        // The playlist for a quality, or null when there is nothing to list.
        render(quality, site, { prefetch = [], ranges = false, source = '' } = {}) {
            const list = this.sent.get(quality);
            if (!list || !list.length) return null;
            // a list without them does not undo the ones the player has loaded already
            if (list[list.length - 1].n === this.last) this.ahead = Math.max(this.ahead, prefetch.length);
            // the recording's pieces are longer than this says; the player polls by it, and has to notice the end of the break
            const td = site.targetDuration || 6;
            const lines = ['#EXTM3U', `#EXT-X-VERSION:${list.some((e) => e.map) ? Math.max(6, Number(site.version) || 0) : site.version || '3'}`, `#EXT-X-TARGETDURATION:${td}`, `#EXT-X-MEDIA-SEQUENCE:${list[0].n}`];
            if (list[0].live !== null) lines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${list[0].live}`);
            if (site.elapsed) lines.push(site.elapsed);
            if (site.total) lines.push(site.total);
            for (const r of site.dateranges) if (ranges || KEEP_RANGES.has(r.cls)) lines.push(r.raw);
            // "the live stream is on": gets the page out of its ad mode when an ad had been let through before
            if (!ranges && source) lines.push(source);
            let map = null;
            for (const e of list) {
                if (e.disc) lines.push('#EXT-X-DISCONTINUITY');
                // each stream has its own init segment: declare it when it changes, after the discontinuity
                if (e.map && e.map !== map) { lines.push(e.map); map = e.map; }
                if (e.pdtRaw) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${e.pdtRaw}`);
                lines.push(`#EXTINF:${e.dur.toFixed(3)},${e.title}`, e.url);
            }
            lines.push(...prefetch);
            if (site.ended) lines.push('#EXT-X-ENDLIST');
            return lines.join('\n') + '\n';
        }
    }

    // client-side ad breaks ("twitch-maf-ad": the player fetches the ad itself, the segments stay live) are dropped: they only stall the player
    const dropMaf = (text) => (text.includes('twitch-maf-ad') ? text.split('\n').filter((l) => !/^#EXT-X-DATERANGE:.*CLASS="twitch-maf-ad"/.test(l)).join('\n') : text);

    // An ad is announced a poll before its first segment. The page must not hear of it: it would go into its ad mode for an ad that never plays.
    // The player must not get the ad's first pieces, which are among the prefetched ones by then.
    function dropAnnouncement(text) {
        let adNext = false;
        return text.split('\n').filter((l) => {
            if (l.startsWith('#EXT-X-DATERANGE:') && AD_RANGE.test(l)) { adNext = true; return false; }
            if (l.startsWith('#EXTINF:') || l.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) adNext = false;
            return !(adNext && (l.startsWith('#EXT-X-TWITCH-PREFETCH:') || l.startsWith('#EXT-X-DISCONTINUITY')));
        }).join('\n');
    }

    // The qualities of a master playlist.
    function parseMaster(text) {
        const rows = text.split('\n');
        const out = [];
        rows.forEach((l, i) => {
            if (!l.startsWith('#EXT-X-STREAM-INF:')) return;
            const url = (rows[i + 1] || '').trim();
            if (!url.startsWith('https://')) return;
            const codecs = l.match(/CODECS="([^"]+)"/)?.[1] || '';
            const video = /^(avc1|hev1|hvc1|av01)/.exec(codecs)?.[1] || '';
            const height = Number(l.match(/RESOLUTION=\d+x(\d+)/)?.[1]) || 0;
            const fps = Math.round(Number(l.match(/FRAME-RATE=([\d.]+)/)?.[1]) || 0);
            out.push({ url, height, fps, video: video.replace('hvc1', 'hev1'), codecs });
        });
        return out;
    }

    // The quality of another session closest to the one the player shows: never more than it, in the same codec or in H.264, which every player can switch to.
    function pickVariant(variants, want) {
        if (!want.video) return variants.find((v) => !v.video) || null;
        const score = (v) => (v.height <= want.height ? v.height : -v.height) * 100 + (v.video === want.video ? 20 : 0) + (v.fps === want.fps ? 2 : 0);
        return variants.filter((v) => v.height && (v.video === want.video || v.video === 'avc1')).reduce((best, v) => (!best || score(v) > score(best) ? v : best), null);
    }

    // The video codec an init segment is for, '' for anything else the player appends.
    function initCodec(data) {
        const b = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        const word = (i) => b[i] * 0x1000000 + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
        const name = (i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
        for (let at = 0; at + 8 <= b.length && word(at) >= 8; at += word(at)) {
            const box = name(at + 4);
            if (box === 'moov') {
                for (let i = at + 8, end = Math.min(at + word(at), b.length) - 8; i < end; i++) {
                    const config = name(i);
                    if (config === 'avcC') return 'avc1.' + [...b.subarray(i + 5, i + 8)].map((n) => n.toString(16).padStart(2, '0')).join('');
                    if (config === 'hvcC') return 'hev1';
                    if (config === 'av1C') return 'av01';
                }
                return '';
            }
            if (box !== 'ftyp') return '';
        }
        return '';
    }

    // A swap can bring H.264 to a 1440p player set up for HEVC or AV1; unless the buffer is told first, playback ends there.
    function followCodec(scope) {
        if (!scope.SourceBuffer) return;
        const VIDEO = /(avc1|avc3|hvc1|hev1|av01)[^,"]*/;
        const kind = (type) => (VIDEO.exec(type)?.[1] || '').replace('hvc1', 'hev1').replace('avc3', 'avc1');
        const buffers = new WeakMap(); // buffer -> the type the player gave it, and the codec it takes now
        const source = scope.MediaSource.prototype;
        const buffer = scope.SourceBuffer.prototype;
        const { addSourceBuffer } = source;
        const { changeType, appendBuffer } = buffer;
        source.addSourceBuffer = function (type) {
            const made = addSourceBuffer.call(this, type);
            buffers.set(made, { type, codec: kind(type) });
            return made;
        };
        buffer.changeType = function (type) {
            changeType.call(this, type);
            buffers.set(this, { type, codec: kind(type) });
        };
        buffer.appendBuffer = function (data) {
            const b = buffers.get(this);
            const video = b && b.codec ? initCodec(data) : '';
            const codec = kind(video);
            if (codec && codec !== b.codec) {
                changeType.call(this, codec === kind(b.type) ? b.type : b.type.replace(VIDEO, video));
                b.codec = codec;
            }
            appendBuffer.call(this, data);
        };
    }

    return { parseMedia, parseArchive, parseMaster, pickVariant, hasAd, liveSource, liveTail, Timeline, dropMaf, dropAnnouncement, followCodec };
}
if (typeof module !== 'undefined') module.exports = ttvAdblockSwapLib;
