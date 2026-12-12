'use strict';

// Keep in sync with background.js.
const DEFAULT_SERVER = 'https://adblock.muleyo.dev';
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
    const { onOffTTV, serverUrlTTV } = await chrome.storage.local.get(['onOffTTV', 'serverUrlTTV']);
    const stored = (serverUrlTTV || '').replace(/\/+$/, '');
    const server = SERVER_RE.test(stored) ? stored : DEFAULT_SERVER;
    const host = new URL(server).host;
    if (onOffTTV === 'false') {
        show('off', 'Paused', 'Twitch plays as usual.');
        return;
    }
    show('checking', 'Checking server', host);
    try {
        const res = await fetch(server + '/health', { signal: AbortSignal.timeout(3000), cache: 'no-store' });
        if (res.ok) show('on', 'Active', 'Ad-free playback via ' + host);
        else show('warn', 'Server needs attention', 'Twitch plays as usual until it recovers. ' + host);
    } catch {
        show('warn', 'Server unreachable', 'Twitch plays as usual. ' + host);
    }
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
    if (area === 'local' && (changes.onOffTTV || changes.serverUrlTTV)) refreshStatus();
});

chrome.storage.local.get(['onOffTTV', 'serverUrlTTV'], (result) => {
    if (result.onOffTTV) onOff.checked = result.onOffTTV == 'true';
    serverUrl.value = result.serverUrlTTV || '';
    refreshStatus();
});
