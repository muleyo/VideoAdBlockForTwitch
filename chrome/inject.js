// Runs in the page itself (manifest: world MAIN, before any of Twitch's scripts). The player fetches its playlists inside a web
// worker, out of reach of the extension's other scripts, so the worker's source gets a prelude that wraps its fetch (worker.js).
(function () {
    'use strict';
    // the extension's own small ad player has to see the ads
    if (window.name === 'ttv-adblock-support') return;
    if (typeof ttvAdblockSwapLib !== 'function' || typeof ttvAdblockWorkerHook !== 'function') return;

    const CHANNEL = 'ttv-adblock';
    let enabled = true;
    try {
        // the extension's other scripts tell the page when the switch in the popup changes
        new BroadcastChannel(CHANNEL).onmessage = (e) => { if (e.data && e.data.k === 'cfg') enabled = e.data.enabled !== false; };
    } catch {
        return;
    }

    // the viewer's own login, read the way Twitch's page reads it; the hook sends it to Twitch's API and nowhere else
    const authToken = () => {
        try {
            const m = document.cookie.match(/(?:^|;\s*)auth-token=([^;]*)/);
            const v = m ? decodeURIComponent(m[1]) : '';
            return /^[A-Za-z0-9_-]{10,200}$/.test(v) ? v : '';
        } catch {
            return '';
        }
    };

    const NativeWorker = window.Worker;
    window.Worker = class Worker extends NativeWorker {
        constructor(url, options) {
            let target = url;
            try {
                const href = String(url);
                if (href.startsWith('blob:') && !(options && options.type === 'module')) {
                    // the player's worker is a one-line blob that imports Twitch's player code
                    const xhr = new XMLHttpRequest();
                    xhr.open('GET', href, false);
                    xhr.send();
                    const source = xhr.responseText;
                    if (xhr.status === 200 && source.length < 5000 && /importScripts\s*\(/.test(source)) {
                        const prelude = '(' + ttvAdblockWorkerHook + ')(self,(' + ttvAdblockSwapLib + ')(),' + JSON.stringify({ channel: CHANNEL, enabled, auth: authToken(), debug: localStorage.getItem('ttv-adblock-debug') === '1' }) + ');\n';
                        target = URL.createObjectURL(new Blob([prelude, source], { type: 'text/javascript' }));
                    }
                }
            } catch {}
            super(target, options);
        }
    };
})();
