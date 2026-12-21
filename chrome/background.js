const RULE_ID = 1000;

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

// The ads are swapped out in the page (inject.js), no server needed. A Turbo server is optional: when the viewer enters one,
// Twitch's player asks it for the stream playlist instead of usher.ttvnw.net.
// The rule is dropped while the server is unreachable so Twitch keeps working instead of failing.
// Same shape the popup accepts; the value ends up in a regexSubstitution, so nothing else may get through.
const SERVER_RE = /^(https:\/\/[a-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)$/i;

// The server is only contacted while Twitch is open: a twitch.tv tab, or a player embedded on another site (it pings us).
const TWITCH_TABS = 'https://*.twitch.tv/*';
const TWITCH_URL_RE = /^https:\/\/([a-z0-9-]+\.)*twitch\.tv\//i;
const EMBED_TTL = 150_000; // embedded players ping every minute
async function twitchOpen() {
    const { embedSeenTTV } = await chrome.storage.session.get('embedSeenTTV');
    if (Date.now() - (embedSeenTTV || 0) < EMBED_TTL) return true;
    return (await chrome.tabs.query({ url: TWITCH_TABS })).length > 0;
}

// Bursts of page loads share one answer.
let lastCheck = { server: '', at: 0, up: false };
async function serverUp(server) {
    if (lastCheck.server === server && Date.now() - lastCheck.at < 20_000) return lastCheck.up;
    const up = await serverIsUp(server);
    lastCheck = { server, at: Date.now(), up };
    return up;
}

// Channels the viewer is subscribed to (the page tells us), kept so their usher request goes to Twitch untouched.
// Subscribers of ad-free channels see no ads there, so the 360p swap would only lower their quality.
const SKIP_ID = 2000;
const SKIP_MAX = 100;
const CHANNEL_RE = /^[a-z0-9_]{1,25}$/;
async function skipList() {
    const { skipTTV } = await chrome.storage.local.get('skipTTV');
    return Array.isArray(skipTTV) ? skipTTV.filter((c) => typeof c === 'string' && CHANNEL_RE.test(c)) : [];
}

const AD_FREE_RE = '^https://usher\\.ttvnw\\.net/api/(?:v2/)?channel/hls/[a-zA-Z0-9_]+\\.m3u8\\?(?:[^#]*&)?token=[^&#]*(?:%22show_ads%22(?:%3A|:)false|%22hide_ads%22(?:%3A|:)true)';

async function syncRule() {
    const { onOffTTV, serverUrlTTV, supportTTV } = await chrome.storage.local.get(['onOffTTV', 'serverUrlTTV', 'supportTTV']);
    const stored = (serverUrlTTV || '').replace(/\/+$/, '');
    const server = SERVER_RE.test(stored) ? stored : '';
    if (!server) {
        await chrome.alarms.clear('server-check');
        const stale = (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id);
        if (stale.length) await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: stale });
        return;
    }
    const open = await twitchOpen();
    // the health check only runs on this alarm, and only while Twitch is open
    if (open) {
        if (!(await chrome.alarms.get('server-check'))) chrome.alarms.create('server-check', { periodInMinutes: 0.5 });
    } else {
        await chrome.alarms.clear('server-check');
    }
    const enabled = open && onOffTTV !== 'false' && (await serverUp(server));
    // the first rule forwards the player's supported_codecs so the server can offer HEVC/AV1 (1440p); the second is the catch-all
    const addRules = enabled ? [{
        id: RULE_ID,
        priority: 2,
        action: { type: 'redirect', redirect: { regexSubstitution: server + '/master/\\1.m3u8?codecs=\\2' } },
        condition: {
            regexFilter: '^https://usher\\.ttvnw\\.net/api/(?:v2/)?channel/hls/([a-zA-Z0-9_]+)\\.m3u8\\?(?:[^#]*&)?supported_codecs=([a-zA-Z0-9%,]*)(?:&.*)?$',
            // only Twitch's own pages: another website must not be able to trigger the redirect and read the server address
            initiatorDomains: ['twitch.tv'],
            resourceTypes: ['xmlhttprequest', 'other'],
        },
    }, {
        id: RULE_ID + 1,
        priority: 1,
        action: { type: 'redirect', redirect: { regexSubstitution: server + '/master/\\1.m3u8' } },
        condition: {
            regexFilter: '^https://usher\\.ttvnw\\.net/api/(?:v2/)?channel/hls/([a-zA-Z0-9_]+)\\.m3u8.*',
            initiatorDomains: ['twitch.tv'],
            resourceTypes: ['xmlhttprequest', 'other'],
        },
    }] : [];
    // "Support streamers": the small second player must see Twitch's ads like any viewer, so what it asks for is neither
    // redirected to the server nor blocked. An allow rule outranks both.
    if (enabled && supportTTV === 'true') {
        addRules.push({
            id: RULE_ID + 2,
            priority: 3,
            action: { type: 'allow' },
            condition: {
                initiatorDomains: ['player.twitch.tv'],
                resourceTypes: ['sub_frame', 'script', 'xmlhttprequest', 'image', 'media', 'ping', 'object', 'font', 'stylesheet', 'websocket', 'other'],
            },
        });
    }
    // The extension's own request for the ad-free session (worker.js, marked ttvpbp) goes to Twitch, not to the server.
    if (enabled) {
        addRules.push({
            id: RULE_ID + 4,
            priority: 5,
            action: { type: 'allow' },
            condition: {
                regexFilter: '^https://usher\\.ttvnw\\.net/api/v2/channel/hls/[a-zA-Z0-9_]+\\.m3u8\\?(?:[^#]*&)?ttvpbp=1(?:&|$)',
                isUrlFilterCaseSensitive: false,
                initiatorDomains: ['twitch.tv'],
                resourceTypes: ['xmlhttprequest', 'other'],
            },
        });
    }
    // Viewers Twitch already serves without ads (subscribers of ad-free channels, Turbo) keep their own full-quality stream.
    // The player's token rides in the usher URL, so its show_ads/hide_ads flags decide it; an allow rule outranks the redirects.
    if (enabled) {
        addRules.push({
            id: RULE_ID + 3,
            priority: 4,
            action: { type: 'allow' },
            condition: {
                regexFilter: AD_FREE_RE,
                isUrlFilterCaseSensitive: false,
                initiatorDomains: ['twitch.tv'],
                resourceTypes: ['xmlhttprequest', 'other'],
            },
        });
    }
    if (enabled) {
        (await skipList()).forEach((channel, i) => addRules.push({
            id: SKIP_ID + i,
            priority: 4,
            action: { type: 'allow' },
            condition: {
                regexFilter: `^https://usher\\.ttvnw\\.net/api/(?:v2/)?channel/hls/${channel}\\.m3u8(?:\\?.*)?$`,
                isUrlFilterCaseSensitive: false,
                initiatorDomains: ['twitch.tv'],
                resourceTypes: ['xmlhttprequest', 'other'],
            },
        }));
    }
    const removeRuleIds = (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id);
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

// Ad statistics: the page reports the ads it swapped out while the user watched, the totals are kept here.
// Serialized so two tabs can't overwrite each other's update.
let statsChain = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.type === 'wake') {
        chrome.storage.session.set({ embedSeenTTV: Date.now() }).then(queueSync).catch(console.error);
        return;
    }
    if (msg?.type === 'sub' || msg?.type === 'adseen') {
        if (typeof msg.channel === 'string' && CHANNEL_RE.test(msg.channel)) updateSkip(msg.type, msg.channel, msg.subscribed === true);
        return;
    }
    if (msg?.type !== 'ads') return;
    const n = Math.min(Math.max(Math.floor(Number(msg.n)) || 0, 0), 50);
    const s = Math.min(Math.max(Number(msg.s) || 0, 0), 3600);
    if (!n && !s) return;
    statsChain = statsChain.then(async () => {
        const { statsTTV } = await chrome.storage.local.get('statsTTV');
        const cur = statsTTV && typeof statsTTV === 'object' ? statsTTV : { ads: 0, seconds: 0, since: Date.now() };
        await chrome.storage.local.set({ statsTTV: { ads: (cur.ads || 0) + n, seconds: (cur.seconds || 0) + s, since: cur.since || Date.now() } });
    }).catch(console.error);
});

// "sub": the page shows the viewer is (not) subscribed to the channel. "adseen": an ad played anyway, so the channel
// is not ad-free for this viewer; it stays on the server for the rest of the browser session.
let skipChain = Promise.resolve();
function updateSkip(kind, channel, subscribed) {
    skipChain = skipChain.then(async () => {
        const { noSkipTTV } = await chrome.storage.session.get('noSkipTTV');
        const noSkip = Array.isArray(noSkipTTV) ? noSkipTTV : [];
        const before = await skipList();
        let list = before.filter((c) => c !== channel);
        if (kind === 'adseen') {
            if (!noSkip.includes(channel)) await chrome.storage.session.set({ noSkipTTV: [...noSkip, channel].slice(-200) });
        } else if (subscribed && !noSkip.includes(channel)) {
            list = [...list, channel].slice(-SKIP_MAX);
        }
        if (list.length === before.length && list.every((c, i) => c === before[i])) return;
        await chrome.storage.local.set({ skipTTV: list });
        queueSync();
    }).catch(console.error);
}

// Serialize so overlapping triggers can't race on the rule.
let syncChain = Promise.resolve();
function queueSync() {
    syncChain = syncChain.then(syncRule).catch(console.error);
}

chrome.runtime.onInstalled.addListener((details) => {
    handleInstalled(details);
    queueSync();
});
chrome.runtime.onStartup.addListener(queueSync);
// a Twitch page starts loading (before its player asks for a playlist), or a tab goes away
chrome.tabs.onUpdated.addListener((id, info, tab) => {
    if (info.status === 'loading' && TWITCH_URL_RE.test(tab.url || '')) queueSync();
});
chrome.tabs.onRemoved.addListener(queueSync);
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'server-check') queueSync();
});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.onOffTTV || changes.serverUrlTTV || changes.supportTTV)) queueSync();
});
queueSync();
