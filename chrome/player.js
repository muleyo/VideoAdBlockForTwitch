'use strict';

// A player embedded on another site has no twitch.tv tab: tell the background one is open, so the server rule stays on
const wake = () => chrome.runtime.sendMessage({ type: 'wake' }).catch(() => {});
wake();
setInterval(wake, 60_000);

// Runs inside player.twitch.tv frames, but only does anything in the extension's own small ad player: it asks for the lowest
// quality, the picture is not meant to be watched, and it keeps the bandwidth down. A frame's name is chosen by whoever embeds
// it, so it also has to sit on www.twitch.tv: another site must not be able to change the viewer's player settings.
let parentOrigin = '';
try { parentOrigin = new URL(document.referrer).origin; } catch {}
if (window.name === 'ttv-adblock-support' && parentOrigin === 'https://www.twitch.tv') {
    try {
        // player.twitch.tv's storage is shared with the user's other embeds: put their values back when this frame goes away
        const keys = ['video-quality', 'volume', 'video-muted'];
        const saved = keys.map((k) => [k, localStorage.getItem(k)]);
        window.addEventListener('pagehide', () => {
            for (const [k, v] of saved) {
                try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {}
            }
        });
        localStorage.setItem('video-quality', JSON.stringify({ default: '160p30' }));
        localStorage.setItem('volume', '0');
        localStorage.setItem('video-muted', JSON.stringify({ default: true }));
    } catch {}
}
