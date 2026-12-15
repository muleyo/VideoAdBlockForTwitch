const RULE_ID = 1000;
const DEFAULT_SERVER = 'https://adblock.muleyo.dev';

// Show options and install message on first install only.
function handleInstalled(details) {
    if (details.reason == 'install') {
        let createData = {
            focused: true,
            type: 'popup',
            url: 'popup/install.html',
            width: 365,
            height: 750,
        };
        chrome.windows.create(createData);
    }
}

async function serverIsUp(server) {
    try {
        const res = await fetch(server + '/health', { signal: AbortSignal.timeout(3000), cache: 'no-store' });
        return res.ok;
    } catch {
        return false;
    }
}

// Twitch's player asks usher.ttvnw.net for the stream playlist; with the rule on, it gets ours instead.
// The rule is dropped while the server is unreachable so Twitch keeps working (with ads) instead of failing.
// Same shape the popup accepts; the value ends up in a regexSubstitution, so nothing else may get through.
const SERVER_RE = /^(https:\/\/[a-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)$/i;

async function syncRule() {
    const { onOffTTV, serverUrlTTV } = await chrome.storage.local.get(['onOffTTV', 'serverUrlTTV']);
    const stored = (serverUrlTTV || '').replace(/\/+$/, '');
    const server = SERVER_RE.test(stored) ? stored : DEFAULT_SERVER;
    const enabled = onOffTTV !== 'false' && (await serverIsUp(server));
    // the first rule forwards the player's supported_codecs so the server can offer HEVC/AV1 (1440p); the second is the catch-all
    const addRules = enabled ? [{
        id: RULE_ID,
        priority: 2,
        action: { type: 'redirect', redirect: { regexSubstitution: server + '/master/\\1.m3u8?codecs=\\2' } },
        condition: {
            regexFilter: '^https://usher\\.ttvnw\\.net/api/(?:v2/)?channel/hls/([a-zA-Z0-9_]+)\\.m3u8\\?(?:[^#]*&)?supported_codecs=([a-zA-Z0-9%,]*)(?:&.*)?$',
            resourceTypes: ['xmlhttprequest', 'other'],
        },
    }, {
        id: RULE_ID + 1,
        priority: 1,
        action: { type: 'redirect', redirect: { regexSubstitution: server + '/master/\\1.m3u8' } },
        condition: {
            regexFilter: '^https://usher\\.ttvnw\\.net/api/(?:v2/)?channel/hls/([a-zA-Z0-9_]+)\\.m3u8.*',
            resourceTypes: ['xmlhttprequest', 'other'],
        },
    }] : [];
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [RULE_ID, RULE_ID + 1], addRules });
}

// Serialize so overlapping triggers can't race on the rule.
let syncChain = Promise.resolve();
function queueSync() {
    syncChain = syncChain.then(syncRule).catch(console.error);
}

chrome.runtime.onInstalled.addListener((details) => {
    handleInstalled(details);
    chrome.alarms.create('server-check', { periodInMinutes: 0.5 });
    queueSync();
});
chrome.runtime.onStartup.addListener(queueSync);
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'server-check') queueSync();
});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.onOffTTV || changes.serverUrlTTV)) queueSync();
});
queueSync();
