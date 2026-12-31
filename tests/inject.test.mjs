// node --test --test-force-exit tests/*.test.mjs    The page script against a mocked Twitch API: what a viewer banned from a channel gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../chrome/inject.js', import.meta.url), 'utf8');
const GQL = 'https://gql.twitch.tv/gql';
const token = (reason, value) => ({ data: { streamPlaybackAccessToken: { value, signature: 's', authorization: { isForbidden: reason !== 'NONE', forbiddenReasonCode: reason } } } });

// api: what Twitch answers one question with; signedIn: whether the question came with the page's login
function newPage(api) {
    const asked = [];
    const fetch = async (url, init = {}) => {
        const signedIn = !!init.headers?.Authorization || init.credentials === 'include';
        asked.push({ url: String(url), signedIn, body: init.body });
        if (!String(url).startsWith(GQL)) return new Response('other');
        const ask = JSON.parse(init.body);
        const answer = Array.isArray(ask) ? ask.map((a) => api(a, signedIn)) : api(ask, signedIn);
        return answer instanceof Error ? Promise.reject(answer) : Response.json(answer);
    };
    let bus;
    const window = { name: '', fetch, Worker: class {} };
    vm.runInNewContext(source, {
        window, Response, URL, setTimeout, clearTimeout, crypto,
        BroadcastChannel: class { constructor() { bus = this; } postMessage() {} },
        ttvAdblockSwapLib: () => ({ followCodec() {} }), ttvAdblockWorkerHook: () => {},
    });
    const ask = async (body) => (await window.fetch(GQL, { method: 'POST', headers: { Authorization: 'OAuth mine' }, credentials: 'include', body: JSON.stringify(body) })).json();
    return { asked, ask, window, say: (m) => bus.onmessage({ data: m }) };
}
const live = { operationName: 'PlaybackAccessToken', variables: { login: 'hook', isLive: true } };
const lockedOut = (ask, signedIn) => (ask.operationName !== live.operationName ? { data: { name: ask.operationName, signedIn } } : signedIn ? token('CHANNEL_RESTRICTED_BANNED_USER', 'no') : token('NONE', 'open'));
const valueOf = (answer) => answer.data.streamPlaybackAccessToken.value;

test('banned from the channel: the page gets the token of a signed-out viewer, asked for without login and cookies', async () => {
    const page = newPage(lockedOut);
    assert.equal(valueOf(await page.ask(live)), 'open');
    assert.deepEqual(page.asked.map((a) => a.signedIn), [true, false]);
    assert.deepEqual(JSON.parse(page.asked[1].body), [live]);
});

test('asked for together with other things: only the refused token is replaced, the rest stays the signed-in viewer\'s', async () => {
    const page = newPage(lockedOut);
    const [user, stream, chat] = await page.ask([{ operationName: 'User' }, live, { operationName: 'Chat' }]);
    assert.deepEqual([user.data, valueOf(stream), chat.data], [{ name: 'User', signedIn: true }, 'open', { name: 'Chat', signedIn: true }]);
    assert.deepEqual(JSON.parse(page.asked[1].body), [live]);
});

test('everything else is left alone: a token that is fine, other refusals, other requests', async () => {
    for (const reason of ['NONE', 'GEOBLOCKED', 'UNAUTHORIZED', 'UNAUTHORIZED_ENTITLEMENTS']) {
        const page = newPage(() => token(reason, 'mine'));
        assert.equal(valueOf(await page.ask(live)), 'mine', reason);
        assert.equal(page.asked.length, 1, reason);
    }
    const page = newPage(lockedOut);
    assert.equal(await (await page.window.fetch('https://static.twitchcdn.net/x.js')).text(), 'other');
    assert.equal(page.asked.length, 1);
});

test('switched off, or no answer to the second question: the page gets what Twitch said first', async () => {
    let page = newPage(lockedOut);
    page.say({ k: 'cfg', enabled: false });
    assert.equal(valueOf(await page.ask(live)), 'no');
    assert.equal(page.asked.length, 1);
    page = newPage((ask, signedIn) => (signedIn ? lockedOut(ask, true) : { errors: [{ message: 'service error' }] }));
    assert.equal(valueOf(await page.ask(live)), 'no');
});
