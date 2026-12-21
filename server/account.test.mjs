// node --test --test-force-exit server/*.test.mjs    /health follows what Twitch's playback token says about the account (mocked here).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const twitch = { flags: { turbo: true }, status: 200 };
const probes = [];

globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'gql.twitch.tv') {
        const body = JSON.parse(init.body || '{}');
        probes.push({ login: body.variables.login, playerType: body.variables.playerType, auth: init.headers.Authorization });
        if (twitch.status !== 200) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: twitch.status });
        const value = JSON.stringify({ expires: Math.floor(Date.now() / 1000) + 3600, ...twitch.flags });
        return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { value, signature: 's' } } }));
    }
    return new Response('', { status: 404 });
};

process.env.PORT = '18788';
process.env.TWITCH_AUTH_TOKEN = 'abcdefghijklmnopqrstuvwxyz1234';
globalThis.ADBLOCK_TUNING = { accountCheckSec: 1 };
await import('./server.mjs');
await new Promise((r) => setTimeout(r, 300));

const health = () => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: 18788, path: '/health' }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the probe runs every second
const settle = () => sleep(1500);

test('an ad-free token: /health is 200, asked for the channel "twitch" as the account', async () => {
    assert.deepEqual(await health(), { status: 200, body: 'ok' });
    assert.deepEqual(probes[0], { login: 'twitch', playerType: 'site', auth: 'OAuth abcdefghijklmnopqrstuvwxyz1234' });
});

test('show_ads true: /health turns 503, without saying why', async () => {
    twitch.flags = { turbo: false, show_ads: true };
    await settle();
    assert.deepEqual(await health(), { status: 503, body: 'unhealthy' });
});

test('show_ads false or hide_ads true count as ad-free too', async () => {
    twitch.flags = { turbo: false, show_ads: false };
    await settle();
    assert.equal((await health()).status, 200);
    twitch.flags = { show_ads: true, hide_ads: true };
    await settle();
    assert.equal((await health()).status, 200);
});

test('Twitch errors say nothing about the account: the last answer stays', async () => {
    twitch.status = 503;
    await settle();
    assert.equal((await health()).status, 200);
    twitch.flags = { show_ads: true };
    twitch.status = 200;
    await settle();
    assert.equal((await health()).status, 503);
    twitch.status = 502;
    await settle();
    assert.equal((await health()).status, 503, 'an unhealthy answer is kept as well');
});

test('a refused token (401): /health is 503, and recovers once Twitch takes it again', async () => {
    twitch.flags = { turbo: true };
    twitch.status = 200;
    await settle();
    assert.equal((await health()).status, 200);
    twitch.status = 401;
    await settle();
    assert.equal((await health()).status, 503);
    twitch.status = 200;
    await settle();
    assert.equal((await health()).status, 200);
});
