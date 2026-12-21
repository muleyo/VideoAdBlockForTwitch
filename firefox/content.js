'use strict';

// Runs on twitch.tv. Jobs: tell the page's player hook whether the extension is on (the hook itself runs in the page, inject.js),
// show "Blocking ads..." and count the ads it swaps out, and (opt-in) show a small muted second player that plays the ads so the
// streamer is paid for them.

const SERVER_RE = /^(https:\/\/[a-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)$/i;
// first path segments that are Twitch pages, not channels
const RESERVED = new Set([
    'directory', 'videos', 'settings', 'subscriptions', 'inventory', 'wallet', 'drops', 'friends', 'downloads', 'jobs', 'turbo',
    'prime', 'p', 'popout', 'embed', 'moderator', 'u', 'search', 'following', 'payments', 'store', 'team', 'broadcast', 'clips',
    'schedule', 'about', 'user', 'login', 'signup', 'privacy', 'legal', 'bits', 'gift', 'support', 'creatorcamp',
]);
const BOX_ID = 'ttv-adblock-support';
const FRAME_NAME = 'ttv-adblock-support';

let settings = { enabled: true, server: '', support: false };
const dismissed = new Set();

// page <-> extension: the hook in the player's worker listens here for the switch, and reports the swaps here
const bus = new BroadcastChannel('ttv-adblock');

function loadSettings(items) {
    const stored = (items.serverUrlTTV || '').replace(/\/+$/, '');
    settings = {
        enabled: items.onOffTTV !== 'false',
        // a Turbo server is optional: without one the ads are swapped out in the browser alone
        server: SERVER_RE.test(stored) ? stored : '',
        support: items.supportTTV === 'true',
    };
    bus.postMessage({ k: 'cfg', enabled: settings.enabled });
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

// The ad-free stream is only available to signed-in viewers: remember whether anybody is signed in, so the popup can say so.
// (Only the fact is kept, never the login itself.)
let signedInReported = null;
function reportSignedIn() {
    const now = /(?:^|;\s*)auth-token=[^;]+/.test(document.cookie);
    if (now === signedInReported) return;
    signedInReported = now;
    chrome.storage.local.set({ signedInTTV: now ? 'true' : 'false' });
}
reportSignedIn();
setInterval(reportSignedIn, 5000);

// The channel whose stream page this is, or null (home, directory, videos, clips, settings, ...).
function currentChannel() {
    const parts = location.pathname.split('/').filter(Boolean);
    if (parts.length !== 1) return null;
    const name = parts[0].toLowerCase();
    return /^[a-z0-9_]{1,25}$/.test(name) && !RESERVED.has(name) ? name : null;
}
const hasVideo = () => !!document.querySelector('video');

// --- "Blocking ads..." ------------------------------------------------------------------------------------------------

// While a break is swapped for the live 360p stream, say so on the player (the picture is lower quality for a moment).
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

// The hook posts one message per swapped playlist (every couple of seconds while a break lasts): n new ads, s seconds of them.
// The page can post here too; the background clamps what it takes.
const BLOCK_HOLD_MS = 6000; // no message for this long: the break is over
let blockTimer = 0;
bus.onmessage = (e) => {
    const m = e.data;
    if (!m || m.k !== 'block' || !settings.enabled || !hasVideo()) return;
    setBlocking(true);
    clearTimeout(blockTimer);
    blockTimer = setTimeout(() => setBlocking(false), BLOCK_HOLD_MS);
    const n = Math.min(Math.max(Math.floor(Number(m.n)) || 0, 0), 50);
    const s = Math.min(Math.max(Number(m.s) || 0, 0), 3600);
    if (n > 0 || s > 0) chrome.runtime.sendMessage({ type: 'ads', n, s });
};

// --- subscribed viewers -----------------------------------------------------------------------------------------------

// With a Turbo server, subscribers of ad-free channels get no ads from Twitch, so the background keeps those channels out of the redirect.
// The page shows a "manage" button to subscribers and a "subscribe" button to everyone else.
const AD_UI = '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]';
const subReported = new Map(); // channel -> last state sent
let adReportedAt = 0;
function checkSubscription() {
    const channel = currentChannel();
    if (!channel || !settings.enabled || !settings.server || !hasVideo()) return;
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
