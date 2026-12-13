import test from 'node:test';
import assert from 'node:assert/strict';
import { Analytics, aptabaseAppKey, aptabaseEndpoint, type SystemProps } from '../src/main/analytics.ts';

const system: SystemProps = {
  locale: 'en-GB', osName: 'macOS', osVersion: '27.2', appVersion: '0.3.0',
  engineName: 'Chromium', engineVersion: '140.0', isDebug: false, sdkVersion: 'y-term@0.3.0',
};

function setup(enabled = true) {
  const sent: { url: string; init: RequestInit }[] = [];
  let now = Date.UTC(2026, 11, 13, 9);
  const state = { enabled };
  const analytics = new Analytics({
    system, enabled: () => state.enabled, now: () => now, random: () => 0.5,
    send: async (url, init) => { sent.push({ url, init }); return new Response(null, { status: 200 }); },
  });
  return { analytics, sent, state, advance: (ms: number) => { now += ms; } };
}

test('sends an anonymous event to Aptabase with only the event name and system properties', async () => {
  const { analytics, sent } = setup();
  await analytics.track('app_started');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, aptabaseEndpoint);
  assert.equal(sent[0].init.method, 'POST');
  assert.deepEqual(sent[0].init.headers, { 'Content-Type': 'application/json', 'App-Key': aptabaseAppKey });
  const body = JSON.parse(String(sent[0].init.body));
  assert.deepEqual(Object.keys(body).sort(), ['eventName', 'sessionId', 'systemProps', 'timestamp']);
  assert.equal(body.eventName, 'app_started');
  assert.equal(body.timestamp, '2026-12-13T09:00:00.000Z');
  assert.match(body.sessionId, /^\d{10}\d{8}$/);
  assert.deepEqual(body.systemProps, system);
});

test('sends nothing while usage statistics are turned off', async () => {
  const { analytics, sent, state } = setup(false);
  await analytics.track('app_started');
  assert.equal(sent.length, 0);
  state.enabled = true;
  await analytics.track('app_active');
  assert.equal(sent.length, 1);
});

test('keeps a session for an hour of activity and starts a new one after', async () => {
  const { analytics, sent, advance } = setup();
  const session = async () => JSON.parse(String(sent.at(-1)!.init.body)).sessionId as string;
  await analytics.track('app_started');
  const first = await session();
  advance(30 * 60_000);
  await analytics.track('app_active');
  assert.equal(await session(), first);
  advance(61 * 60_000);
  await analytics.track('app_active');
  assert.notEqual(await session(), first);
});

test('swallows network failures', async () => {
  const analytics = new Analytics({ system, enabled: () => true, send: async () => { throw new Error('offline'); } });
  await assert.doesNotReject(analytics.track('app_started'));
});
