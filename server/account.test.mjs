// node --test --test-force-exit server/*.test.mjs    /health follows what Twitch says about the account (mocked here).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const twitch = { hasTurbo: false };

globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const body = JSON.parse(init.body || '{}');
        // the playback token claims "no turbo" on purpose: only the account record may decide
        if (body.operationName === 'PlaybackAccessToken') {
            const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 3600, turbo: false, show_ads: true });
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
        }
        return new Response(JSON.stringify({ data: { currentUser: { hasTurbo: twitch.hasTurbo } } }));
    }
    return new Response('', { status: 404 });
};

process.env.PORT = '18788';
process.env.BLOCK_ADS = 'false';
process.env.TWITCH_AUTH_TOKEN = 'abcdefghijklmnopqrstuvwxyz1234';
process.env.REQUIRE_TURBO = 'true';
globalThis.ADBLOCK_TUNING = { accountCheckSec: 1 };
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const health = () => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18788, path: '/health' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('no Turbo on the account: /health is 503', async () => {
    assert.equal(await health(), 503);
});

test('Turbo appears on the account: /health turns 200 although the playback token still says turbo=false', async () => {
    twitch.hasTurbo = true;
    await sleep(1500);
    assert.equal(await health(), 200);
});

test('Turbo ends: /health goes back to 503', async () => {
    twitch.hasTurbo = false;
    await sleep(1500);
    assert.equal(await health(), 503);
});
