'use strict';

// Runs on twitch.tv. Two jobs: count the ads the server saw for the channel being watched, and (opt-in) show a small muted
// second player that plays the ads so the streamer is paid for them.

const DEFAULT_SERVER = 'https://adblock.muleyo.dev';
const SERVER_RE = /^(https:\/\/[a-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)$/i;
// first path segments that are Twitch pages, not channels
const RESERVED = new Set([
    'directory', 'videos', 'settings', 'subscriptions', 'inventory', 'wallet', 'drops', 'friends', 'downloads', 'jobs', 'turbo',
    'prime', 'p', 'popout', 'embed', 'moderator', 'u', 'search', 'following', 'payments', 'store', 'team', 'broadcast', 'clips',
    'schedule', 'about', 'user', 'login', 'signup', 'privacy', 'legal', 'bits', 'gift', 'support', 'creatorcamp',
]);
const BOX_ID = 'ttv-adblock-support';
const FRAME_NAME = 'ttv-adblock-support';

let settings = { enabled: true, server: DEFAULT_SERVER, support: false };
const dismissed = new Set();

function loadSettings(items) {
    const stored = (items.serverUrlTTV || '').replace(/\/+$/, '');
    settings = {
        enabled: items.onOffTTV !== 'false',
        server: SERVER_RE.test(stored) ? stored : DEFAULT_SERVER,
        support: items.supportTTV === 'true',
    };
}
chrome.storage.local.get(['onOffTTV', 'serverUrlTTV', 'supportTTV'], (items) => {
    loadSettings(items);
    syncSupport();
});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    chrome.storage.local.get(['onOffTTV', 'serverUrlTTV', 'supportTTV'], (items) => {
        loadSettings(items);
        syncSupport();
    });
});

// The channel whose stream page this is, or null (home, directory, videos, clips, settings, ...).
function currentChannel() {
    const parts = location.pathname.split('/').filter(Boolean);
    if (parts.length !== 1) return null;
    const name = parts[0].toLowerCase();
    return /^[a-z0-9_]{1,25}$/.test(name) && !RESERVED.has(name) ? name : null;
}
const hasVideo = () => !!document.querySelector('video');

// --- "Blocking ads..." ------------------------------------------------------------------------------------------------

// While the server swaps a break for the live 360p stream, say so on the player (the picture is lower quality for a moment).
const BANNER_ID = 'ttv-adblock-blocking';
const HIDE_ID = 'ttv-adblock-hide-ad-text';
// CSS, not removal: Twitch re-renders the label every tick, and the ad-seen check below still has to find it
function hideAdText(on) {
    const old = document.getElementById(HIDE_ID);
    if (!on) { old?.remove(); return; }
    if (old) return;
    const style = document.createElement('style');
    style.id = HIDE_ID;
    style.textContent = '[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"],' +
        'div:has(> [data-a-target="video-ad-label"]){display:none!important}';
    (document.head || document.documentElement).appendChild(style);
}
function setBlocking(on) {
    const old = document.getElementById(BANNER_ID);
    const video = document.querySelector('video');
    hideAdText(on && !!video);
    if (!on || !video) { old?.remove(); return; }
    const host = video.closest('[data-a-target="video-player"]') || video.parentElement;
    if (!host) return;
    if (old && old.parentElement === host) return;
    old?.remove();
    const banner = document.createElement('div');
    banner.id = BANNER_ID;
    banner.setAttribute('role', 'status');
    // inside the player so it stays visible in full screen; fixed to the corner of the player's own box
    const fixed = getComputedStyle(host).position === 'static';
    banner.style.cssText = `position:${fixed ? 'fixed' : 'absolute'};top:12px;left:12px;z-index:2147483000;pointer-events:none;display:flex;align-items:center;gap:8px;` +
        'padding:6px 12px;border-radius:999px;background:rgba(14,14,16,.82);color:#e9ecf5;font:600 13px/1 system-ui,sans-serif;' +
        'box-shadow:0 0 0 1px rgba(34,211,166,.55),0 4px 14px rgba(0,0,0,.4);';
    const dot = document.createElement('span');
    dot.style.cssText = 'width:8px;height:8px;border-radius:50%;background:#22d3a6;box-shadow:0 0 0 3px rgba(34,211,166,.25);';
    banner.append(dot, document.createTextNode('Blocking ads...'));
    host.appendChild(banner);
}

// --- statistics -----------------------------------------------------------------------------------------------------

// channel -> last { n, s, age } the server reported while this page was open
const cursors = new Map();
const MAX_AGE_NEW = 45_000; // a server session younger than this started with this page, its preroll is ours

async function pollStats() {
    const channel = currentChannel();
    if (!channel || !settings.enabled || !hasVideo()) { setBlocking(false); return; }
    let r;
    try {
        const res = await fetch(`${settings.server}/ads/${channel}`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
        if (!res.ok) return;
        const body = await res.text();
        if (body.length > 200) return; // the answer is three numbers
        r = JSON.parse(body);
    } catch {
        return;
    }
    if (![r?.n, r?.s, r?.age].every((v) => Number.isFinite(v) && v >= 0)) return;
    setBlocking(r.blocking === true);
    const prev = cursors.get(channel);
    let n = 0;
    let s = 0;
    if (!prev) {
        // first look at this channel: only a fresh server session started with us, otherwise count from now on
        if (r.age < MAX_AGE_NEW) { n = r.n; s = r.s; }
    } else if (r.n >= prev.n && r.s >= prev.s) {
        n = r.n - prev.n;
        s = r.s - prev.s;
    } else {
        // the server's counter started over while we watched
        n = r.n;
        s = r.s;
    }
    cursors.set(channel, r);
    if (n > 0 || s > 0) chrome.runtime.sendMessage({ type: 'ads', n, s });
}
// often enough for the banner to follow a break; the answer is a few numbers
setTimeout(() => { pollStats(); setInterval(pollStats, 4000); }, 2000);

// --- subscribed viewers -----------------------------------------------------------------------------------------------

// Subscribers of ad-free channels get no ads from Twitch, so the background keeps those channels out of the redirect.
// The page shows a "manage" button to subscribers and a "subscribe" button to everyone else.
const AD_UI = '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]';
const subReported = new Map(); // channel -> last state sent
let adReportedAt = 0;
function checkSubscription() {
    const channel = currentChannel();
    if (!channel || !settings.enabled || !hasVideo()) return;
    const subscribed = document.querySelector('[data-a-target="manage-sub-button"]') ? true
        : document.querySelector('[data-a-target="subscribe-button"]') ? false : null;
    if (subscribed !== null && subReported.get(channel) !== subscribed) {
        subReported.set(channel, subscribed);
        chrome.runtime.sendMessage({ type: 'sub', channel, subscribed });
    }
    // an ad on screen means this channel is not ad-free for the viewer after all
    if (document.querySelector(AD_UI) && Date.now() - adReportedAt > 30_000) {
        adReportedAt = Date.now();
        chrome.runtime.sendMessage({ type: 'adseen', channel });
    }
}
setInterval(checkSubscription, 3000);

// --- supporting the streamer ------------------------------------------------------------------------------------------

function mountSupport(channel) {
    const box = document.createElement('div');
    box.id = BOX_ID;
    box.dataset.channel = channel;
    // layout size 400x300 (Twitch embeds need that much to play), shown at half size
    box.style.cssText = 'position:fixed;left:16px;bottom:16px;width:200px;height:150px;z-index:2147483000;overflow:hidden;' +
        'border-radius:10px;background:#0e0e10;box-shadow:0 6px 24px rgba(0,0,0,.5);';
    const frame = document.createElement('iframe');
    frame.name = FRAME_NAME;
    frame.title = 'Muted ad player, supports ' + channel;
    frame.allow = 'autoplay';
    frame.width = '400';
    frame.height = '300';
    // clickable: channels with a mature-content gate need a click on "Start Watching" before the player runs
    frame.style.cssText = 'border:0;transform:scale(.5);transform-origin:0 0;';
    frame.src = `https://player.twitch.tv/?channel=${encodeURIComponent(channel)}&parent=${location.hostname}&muted=true&autoplay=true`;
    const label = document.createElement('div');
    label.textContent = 'Supporting ' + channel + ', ads muted';
    label.style.cssText = 'position:absolute;left:0;right:0;bottom:0;padding:3px 24px 3px 8px;font:11px/1.3 system-ui,sans-serif;' +
        'color:#e9ecf5;background:rgba(14,14,16,.82);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '\u00d7';
    close.setAttribute('aria-label', 'Close the ad player');
    close.style.cssText = 'position:absolute;right:2px;bottom:1px;width:20px;height:20px;border:0;background:none;color:#e9ecf5;' +
        'font:16px/1 system-ui,sans-serif;cursor:pointer;padding:0;';
    close.addEventListener('click', () => { dismissed.add(channel); box.remove(); });
    box.append(frame, label, close);
    document.documentElement.appendChild(box);
}

function syncSupport() {
    const box = document.getElementById(BOX_ID);
    const channel = currentChannel();
    const want = settings.enabled && settings.support && channel && !dismissed.has(channel) && hasVideo();
    if (!want) { box?.remove(); return; }
    if (box?.dataset.channel === channel) return;
    box?.remove();
    mountSupport(channel);
}
// Twitch is a single page app: look again when the address or the page changes
setInterval(syncSupport, 3000);
