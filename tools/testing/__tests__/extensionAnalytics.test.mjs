import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

for (const [target, view] of [
    ['extension', 'app'],
    ['extension-chat', 'chat'],
]) {
    test(`${target} page views never send launch credentials or a referrer`, async () => {
        const script = new URL(
            `../../../packages/${target}/src/scripts/googleAnalytic.js`,
            import.meta.url
        );
        const location = new URL(
            `chrome-extension://mock-id/views/${view}.html?sessionId=TEST123&serverUrl=https%3A%2F%2Ftest.example.com&redirectUrl=%2Fprivate#access_token=FRAGMENT123`
        );
        const requests = [];
        let onLoad;
        const storage = { get: async () => ({}), set: async () => {} };
        runInNewContext(await readFile(script, 'utf8'), {
            chrome: { storage: { session: storage, local: storage } },
            self: { crypto: { randomUUID: () => 'analytics-client' } },
            document: { location, title: 'Private org' },
            window: {
                addEventListener(type, handler) {
                    if (type === 'load') onLoad = handler;
                },
            },
            fetch: async (url, init) => requests.push({ url, init }),
        });

        await onLoad();
        assert.equal(requests.length, 1);
        const { url, init } = requests[0];
        assert.ok(!/TEST123|test\.example\.com|FRAGMENT123/i.test(url));
        assert.doesNotMatch(
            JSON.stringify(init),
            /sessionId|TEST123|serverUrl|test\.example\.com|private|access_token|FRAGMENT123/i
        );
        assert.equal(init.referrerPolicy, 'no-referrer');
        const { events } = JSON.parse(init.body);
        assert.equal(events[0].name, 'page_view');
        assert.equal(events[0].params.page_location, undefined);
        assert.match(events[0].params.session_id, /^\d+$/);
    });
}
