import assert from 'node:assert/strict';
import { test } from 'node:test';

// Stub `window.localStorage` so basicStore (used in Node, no chrome) works.
class MemoryStorage {
    private map = new Map<string, string>();
    getItem(key: string) {
        return this.map.has(key) ? this.map.get(key)! : null;
    }
    setItem(key: string, value: string) {
        this.map.set(key, value);
    }
    removeItem(key: string) {
        this.map.delete(key);
    }
    clear() {
        this.map.clear();
    }
}

const memStore = new MemoryStorage();
(globalThis as unknown as { window: unknown }).window = {
    localStorage: memStore,
    sessionStorage: new MemoryStorage(),
};
(globalThis as unknown as { document: unknown }).document = {
    title: 'Private org',
    location: { href: 'https://test.example/path?sessionId=TEST123#SECRET' },
};

type CapturedRequest = { url: string; init: RequestInit | undefined };
const captured: CapturedRequest[] = [];

(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
    captured.push({ url, init });
    return new Response(null, { status: 200 });
};

// Dynamic import so stubs are installed first.
const { default: Analytics } = await import('../analytics.ts');

test('configure: accepts new measurement/api secret without throwing', () => {
    Analytics.configure({ measurementId: 'G-TEST', apiSecret: 'secret-xyz' });
    Analytics.configure(); // no-arg
    Analytics.configure({});
});

test('track: posts a GA event with session_id + engagement time', async () => {
    captured.length = 0;
    memStore.clear();
    await Analytics.track('custom_event', {
        page_location: document.location.href,
        session_id: 'TEST123',
        sessionId: 'TEST123',
        custom_field: 'SECRET',
    });
    assert.equal(captured.length, 1);
    const { url, init } = captured[0];
    assert.ok(url.startsWith('https://www.google-analytics.com/mp/collect?'));
    assert.ok(url.includes('measurement_id=G-TEST'));
    assert.equal(init?.method, 'POST');
    const body = JSON.parse(init!.body as string);
    assert.equal(body.events[0].name, 'custom_event');
    assert.equal(init?.referrerPolicy, 'no-referrer');
    assert.doesNotMatch(String(init?.body), /TEST123|test\.example|SECRET|page_location|sessionId/);
    assert.match(body.events[0].params.session_id, /^\d+$/);
    assert.equal(body.events[0].params.engagement_time_msec, 100);
    assert.ok(typeof body.client_id === 'string' && body.client_id.length > 0);
});

test('track: reuses persisted client_id across calls', async () => {
    captured.length = 0;
    await Analytics.track('second_event');
    await Analytics.track('third_event');
    assert.equal(captured.length, 2);
    const first = JSON.parse(captured[0].init!.body as string).client_id;
    const second = JSON.parse(captured[1].init!.body as string).client_id;
    assert.equal(first, second);
});

test('track: rejects URLs in event names and allowed label fields', async () => {
    captured.length = 0;
    await Analytics.track(document.location.href);
    assert.equal(captured.length, 0);
    await Analytics.trackAction('api', 'execute', {
        entrypoint: document.location.href,
        method: document.location.href,
        body_length: document.location.href,
    });
    assert.equal(captured.length, 1);
    assert.doesNotMatch(JSON.stringify(captured), /TEST123|test\.example|SECRET/);
});

test('trackAppOpen: emits app_opened event with app_name', async () => {
    captured.length = 0;
    await Analytics.trackAppOpen('soql', { entrypoint: 'menu', alias: 'user@test.example' });
    assert.equal(captured.length, 1);
    const event = JSON.parse(captured[0].init!.body as string).events[0];
    assert.equal(event.name, 'app_opened');
    assert.equal(event.params.app_name, 'soql');
    assert.equal(event.params.entrypoint, 'menu');
    assert.equal(event.params.alias, undefined);
});

test('trackAction: emits app_action with action_name', async () => {
    captured.length = 0;
    await Analytics.trackAction('metadata', 'run_query', {
        rows: 5,
        method: 'GET',
        endpoint: document.location.href,
    });
    const event = JSON.parse(captured[0].init!.body as string).events[0];
    assert.equal(event.name, 'app_action');
    assert.equal(event.params.app_name, 'metadata');
    assert.equal(event.params.action_name, 'run_query');
    assert.equal(event.params.rows, 5);
    assert.equal(event.params.method, 'GET');
    assert.equal(event.params.endpoint, undefined);
});

test('trackError: reports occurrences without sending error text', async () => {
    captured.length = 0;
    await Analytics.trackError('api', new Error(document.location.href));
    const event = JSON.parse(captured[0].init!.body as string).events[0];
    assert.equal(event.name, 'app_error');
    assert.equal(event.params.app_name, 'api');
    assert.equal(event.params.message, undefined);
    await Analytics.trackError('api', 'TEST123');
    assert.doesNotMatch(JSON.stringify(captured), /TEST123|test\.example|SECRET/);
});

test('trackError: swallows fetch failures', async () => {
    const originalFetch = globalThis.fetch;
    (globalThis as unknown as { fetch: unknown }).fetch = async () => {
        throw new Error('network');
    };
    try {
        // Should not throw.
        await Analytics.trackError('api', new Error('x'));
    } finally {
        (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
    }
});

test('trackPageView: excludes explicit and implicit URLs and dynamic document titles', async () => {
    captured.length = 0;
    await Analytics.trackPageView({
        appName: 'soql',
        pageTitle: 'Explorer',
        pageLocation: 'chrome-extension://mock-id/views/app.html?sessionId=EXPLICIT',
    });
    await Analytics.trackPageView();
    assert.equal(captured.length, 2);
    const event = JSON.parse(captured[0].init!.body as string).events[0];
    assert.equal(event.name, 'page_view');
    assert.equal(event.params.page_title, 'Explorer');
    assert.equal(event.params.app_name, 'soql');
    assert.doesNotMatch(
        JSON.stringify(captured),
        /page_location|EXPLICIT|Private org|TEST123|test\.example|SECRET/
    );
});
