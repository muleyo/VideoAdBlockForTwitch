'use strict';

// Keep in sync with background.js.
const SERVER_RE = /^(https:\/\/[a-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)$/i;

const onOff = document.querySelector('input[name=checkbox_ad]');
const serverUrl = document.querySelector('input[name=server_url]');
const status = document.getElementById('status');
const title = document.getElementById('status-title');
const detail = document.getElementById('status-detail');
const reload = document.getElementById('reload');

// The manifests carry 0.0.0; the release workflow sets the real version.
const version = chrome.runtime.getManifest().version;
document.getElementById('version').textContent = version === '0.0.0' ? 'dev build' : 'v' + version;

function show(state, heading, text) {
    status.dataset.state = state;
    title.textContent = heading;
    detail.textContent = text;
}

async function refreshStatus() {
    const { onOffTTV, serverUrlTTV, signedInTTV } = await chrome.storage.local.get(['onOffTTV', 'serverUrlTTV', 'signedInTTV']);
    const stored = (serverUrlTTV || '').replace(/\/+$/, '');
    const server = SERVER_RE.test(stored) ? stored : '';
    if (onOffTTV === 'false') {
        show('off', 'Paused', 'Twitch plays as usual.');
        return;
    }
    // the ads are swapped out in the browser; a Turbo server is an optional extra
    if (!server) {
        if (signedInTTV === 'false') show('warn', 'Sign in to Twitch', 'Ad breaks can only be swapped out while you are signed in.');
        else show('on', 'Active', 'Swapping ad breaks for the live stream');
        return;
    }
    const host = new URL(server).host;
    show('checking', 'Checking server', host);
    try {
        const res = await fetch(server + '/health', { signal: AbortSignal.timeout(3000), cache: 'no-store' });
        if (res.ok) show('on', 'Active', 'Ad-free playback via Turbo server ' + host);
        else show('warn', 'Turbo server needs attention', 'Ads are swapped in your browser meanwhile. ' + host);
    } catch {
        show('warn', 'Turbo server unreachable', 'Ads are swapped in your browser meanwhile. ' + host);
    }
}

const supportBox = document.querySelector('input[name=support]');
const statAds = document.getElementById('stat-ads');

function duration(seconds) {
    const s = Math.round(seconds);
    if (s < 60) return s + ' s';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
}

function renderStats(stats) {
    if (!statAds) return;
    const ads = stats?.ads || 0;
    statAds.textContent = ads.toLocaleString();
    document.getElementById('stat-time').textContent = duration(stats?.seconds || 0);
    if (stats?.since) {
        document.getElementById('stat-since').textContent = 'Estimate, since ' + new Date(stats.since).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + '.';
    }
}

if (supportBox) {
    supportBox.addEventListener('change', () => chrome.storage.local.set({ supportTTV: supportBox.checked ? 'true' : 'false' }));
    document.getElementById('stats-reset').addEventListener('click', () => {
        chrome.storage.local.set({ statsTTV: { ads: 0, seconds: 0, since: Date.now() } });
    });
}

onOff.addEventListener('change', () => {
    chrome.storage.local.set({ onOffTTV: onOff.checked ? 'true' : 'false' });
});

serverUrl.addEventListener('change', () => {
    const value = serverUrl.value.trim().replace(/\/+$/, '');
    if (value === '' || SERVER_RE.test(value)) {
        serverUrl.classList.remove('invalid');
        chrome.storage.local.set({ serverUrlTTV: value });
    } else {
        serverUrl.classList.add('invalid');
    }
});

reload.addEventListener('click', async () => {
    const tabs = await chrome.tabs.query({ url: 'https://*.twitch.tv/*' });
    tabs.forEach((tab) => chrome.tabs.reload(tab.id));
    const label = reload.textContent;
    reload.textContent = tabs.length ? `Reloaded ${tabs.length} tab${tabs.length > 1 ? 's' : ''}` : 'No Twitch tabs open';
    setTimeout(() => (reload.textContent = label), 2000);
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.onOffTTV || changes.serverUrlTTV || changes.signedInTTV) refreshStatus();
    if (changes.statsTTV) renderStats(changes.statsTTV.newValue);
});

chrome.storage.local.get(['onOffTTV', 'serverUrlTTV', 'supportTTV', 'statsTTV'], (result) => {
    if (result.onOffTTV) onOff.checked = result.onOffTTV == 'true';
    serverUrl.value = result.serverUrlTTV || '';
    if (supportBox) supportBox.checked = result.supportTTV === 'true';
    renderStats(result.statsTTV);
    refreshStatus();
});
