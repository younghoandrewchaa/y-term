import { openUpdateFeed } from '../src/main/update-feed.ts';
import type { DownloadProgress } from '../src/shared/update-protocol.ts';

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { UpdateManager, selectRelease, fetchLatestRelease } from '../src/main/updates.ts';

const base = 'https://github.com/younghoandrewchaa/y-term/releases/download/v0.2.0/';
function release(version = '0.2.0') {
  const url = base.replace('0.2.0', version);
  return { currentRelease: version, releases: [{ version, updateTo: {
    url: `${url}Y-Term-darwin-arm64-${version}.zip`,
    name: `Y-Term ${version}`, notes: 'Release notes', pub_date: '2026-11-02T00:00:00Z',
  } }] };
}

test('selects only a newer stable manifest with a matching version and trusted architecture asset', () => {
  assert.deepEqual(selectRelease(release(), '0.1.3'), { version: '0.2.0', assetUrl: release().releases[0].updateTo.url });
  assert.equal(selectRelease(release('0.1.3'), '0.1.3'), undefined);
  assert.equal(selectRelease(release('0.1.2'), '0.1.3'), undefined);
  assert.ok(selectRelease(release('0.10.0'), '0.9.0'));
  for (const value of [null, {}, release('0.2.0-beta.1'), { ...release(), releases: [] },
    { ...release(), currentRelease: '0.3.0' }, { currentRelease: '0.2.0', releases: [null, {}] }]) {
    assert.equal(selectRelease(value, '0.1.3'), undefined);
  }
  for (const url of ['https://example.com/update.zip', `${base}Y-Term-darwin-x64-0.2.0.zip`,
    base.replace('v0.2.0', 'v0.1.0') + 'Y-Term-darwin-arm64-0.2.0.zip']) {
    const manifest = release(); manifest.releases[0].updateTo.url = url;
    assert.equal(selectRelease(manifest, '0.1.3'), undefined);
  }
});

test('checks through the website latest manifest download without GitHub API headers', async () => {
  const manifest = release();
  const result = await fetchLatestRelease(async (url, options) => {
    assert.equal(url, 'https://github.com/younghoandrewchaa/y-term/releases/latest/download/update-darwin-arm64.json');
    assert.deepEqual(options?.headers, { Accept: 'application/json' });
    assert.ok(options?.signal instanceof AbortSignal);
    return new Response(JSON.stringify(manifest));
  });
  assert.deepEqual(selectRelease(result, '0.1.3'), { version: '0.2.0', assetUrl: release().releases[0].updateTo.url });
});

test('missing manifests are skipped and failed website requests allow retry', async () => {
  assert.equal(await fetchLatestRelease(async () => new Response('', { status: 404 })), undefined);
  await assert.rejects(fetchLatestRelease(async () => new Response('', { status: 503 })), /503/);
  await assert.rejects(fetchLatestRelease(async () => new Response('invalid json')));
});

const openFeed = async ({ assetUrl }: { assetUrl: string }) => ({ url: assetUrl, close() {} });

class NativeUpdater extends EventEmitter {
  feeds: unknown[] = [];
  downloads = 0;
  installs = 0;
  setFeedURL(options: unknown) { this.feeds.push(options); }
  checkForUpdates() { this.downloads++; }
  quitAndInstall() { this.installs++; }
}
function setup(enabled = true) {
  const native = new NativeUpdater();
  let requests = 0; let confirmations = 0; let accepted = true; let now = 0;
  let fetchRelease = async (): Promise<unknown> => { requests++; return release(); };
  const states: string[] = [];
  const manager = new UpdateManager({ version: '0.1.3', enabled, native, openFeed,
    fetchRelease: () => fetchRelease(), confirm: async () => { confirmations++; return accepted; },
    publish: state => states.push(state.status), now: () => now,
  });
  return { manager, native, states, get requests() { return requests; }, get confirmations() { return confirmations; },
    setAccepted(value: boolean) { accepted = value; }, setFetch(value: typeof fetchRelease) { fetchRelease = value; },
    advance() { now += 5 * 60_000; },
  };
}

test('checks without downloading, coalesces concurrent checks, and throttles new tabs', async () => {
  const f = setup();
  await Promise.all([f.manager.check(), f.manager.check(), f.manager.check()]);
  assert.equal(f.requests, 1); assert.equal(f.native.downloads, 0);
  assert.deepEqual(f.manager.getState(), { version: '0.1.3', status: 'available', latestVersion: '0.2.0' });
  await f.manager.check(); assert.equal(f.requests, 1);
  f.advance(); await f.manager.check(); assert.equal(f.requests, 2);
});

test('confirmation cancellation preserves availability and does not start a download', async () => {
  const f = setup(); await f.manager.check(); f.setAccepted(false);
  await f.manager.install();
  assert.equal(f.native.downloads, 0); assert.equal(f.manager.getState().status, 'available');
});

test('installing skips past the noticed version to the latest release', async () => {
  const f = setup(); await f.manager.check();
  f.setFetch(async () => release('0.4.0'));
  await f.manager.install();
  assert.deepEqual(f.native.feeds, [{ url: release('0.4.0').releases[0].updateTo.url, serverType: 'json' }]);
  assert.deepEqual(f.manager.getState(), { version: '0.1.3', status: 'downloading', latestVersion: '0.4.0' });
});

test('a failed latest-release lookup while installing can be retried without installing a stale version', async () => {
  const f = setup(); await f.manager.check();
  f.setFetch(async () => { throw new Error('offline'); });
  await f.manager.install();
  assert.equal(f.native.downloads, 0);
  assert.equal(f.manager.getState().status, 'error'); assert.equal(f.manager.getState().latestVersion, '0.2.0');
  f.setFetch(async () => release('0.4.0')); await f.manager.install();
  assert.equal(f.native.downloads, 1); assert.equal(f.manager.getState().latestVersion, '0.4.0');
});

test('a release withdrawn before installing is not downloaded', async () => {
  const f = setup(); await f.manager.check();
  f.setFetch(async () => release('0.1.3'));
  await f.manager.install();
  assert.equal(f.native.downloads, 0);
  assert.deepEqual(f.manager.getState(), { version: '0.1.3', status: 'idle' });
});

test('one confirmed click downloads then installs only after update-downloaded', async () => {
  const f = setup(); await f.manager.check();
  await Promise.all([f.manager.install(), f.manager.install()]);
  assert.equal(f.confirmations, 1); assert.equal(f.native.downloads, 1); assert.equal(f.native.installs, 0);
  assert.deepEqual(f.native.feeds, [{ url: release().releases[0].updateTo.url, serverType: 'json' }]);
  assert.equal(f.manager.isInstalling, false);
  f.native.emit('update-downloaded');
  assert.equal(f.native.installs, 1); assert.equal(f.manager.isInstalling, true);
  assert.equal(f.states.at(-1), 'installing');
  await f.manager.check(); assert.equal(f.requests, 2);
});

test('offline checks can be retried immediately and download errors retain the update', async () => {
  const f = setup(); f.setFetch(async () => { throw new Error('offline'); });
  await f.manager.check(); assert.equal(f.manager.getState().status, 'error');
  f.setFetch(async () => release()); await f.manager.check(true);
  await f.manager.install(); f.native.emit('error', new Error('signature or network failure'));
  assert.equal(f.manager.getState().status, 'error'); assert.equal(f.native.installs, 0);
  assert.equal(f.manager.getState().latestVersion, '0.2.0');
  await f.manager.install(); assert.equal(f.native.downloads, 2);
});

test('disabled builds show the current version without network or updater activity', async () => {
  const f = setup(false); await f.manager.check(true); await f.manager.install();
  assert.equal(f.requests, 0); assert.equal(f.native.downloads, 0);
  assert.deepEqual(f.manager.getState(), { version: '0.1.3', status: 'disabled' });
});

test('native no-update response recovers instead of remaining busy', async () => {
  const f = setup(); await f.manager.check(); await f.manager.install();
  f.native.emit('update-not-available');
  assert.equal(f.manager.getState().status, 'idle'); assert.equal(f.native.installs, 0);
});

test('saves tabs for the new version just before restarting, without letting failures block it', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  for (const fail of [false, true]) {
    const native = new NativeUpdater();
    const calls: string[] = [];
    native.quitAndInstall = () => { calls.push('install'); };
    const manager = new UpdateManager({ version: '0.1.3', enabled: true, native, openFeed, fetchRelease: async () => release(),
      confirm: async () => true, publish: () => {},
      beforeRestart: version => { calls.push(`save ${version}`); if (fail) throw new Error('disk full'); },
      restartFailed: () => calls.push('discard') });
    await manager.check(); await manager.install();
    assert.deepEqual(calls, []);
    native.emit('update-downloaded');
    assert.deepEqual(calls, ['save 0.2.0', 'install']);
  }
  assert.equal(logged.mock.callCount(), 1);
});

test('discards saved tabs when the restart cannot begin', async () => {
  const native = new NativeUpdater();
  native.quitAndInstall = () => { throw new Error('not signed'); };
  const calls: string[] = [];
  const manager = new UpdateManager({ version: '0.1.3', enabled: true, native, openFeed, fetchRelease: async () => release(),
    confirm: async () => true, publish: () => {}, beforeRestart: () => calls.push('save'), restartFailed: () => calls.push('discard') });
  await manager.check(); await manager.install();
  native.emit('update-downloaded');
  assert.deepEqual(calls, ['save', 'discard']);
  assert.equal(manager.getState().status, 'error');
});

test('the local feed streams only the selected ZIP once and counts bytes with or without a length', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  for (const total of [6, undefined]) {
    const progress: DownloadProgress[] = [];
    const selected = selectRelease(release(), '0.1.3')!;
    let requests = 0;
    const feed = await openUpdateFeed(selected, value => progress.push(value), async url => {
      assert.equal(url, selected.assetUrl);
      requests++;
      const chunks = ['abc', 'def'];
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          now += 150;
          const chunk = chunks.shift();
          if (chunk) controller.enqueue(new TextEncoder().encode(chunk));
          else controller.close();
        },
      }, { highWaterMark: 0 });
      return new Response(body, { headers: total ? { 'Content-Length': String(total) } : {} });
    });
    t.after(() => feed.close());
    assert.equal((await fetch(feed.url + '-wrong')).status, 404);
    const manifest = await (await fetch(feed.url)).json();
    assert.equal(manifest.currentRelease, selected.version);
    const zip = manifest.releases[0].updateTo.url;
    assert.equal(await (await fetch(zip)).text(), 'abcdef');
    assert.deepEqual(progress[0], { received: 0, total });
    assert.deepEqual(progress[1], { received: 3, total });
    assert.deepEqual(progress.at(-1), { received: 6, total: 6, complete: true });
    assert.equal((await fetch(zip)).status, 404);
    assert.equal(requests, 1);
  }
});

test('a truncated transfer never reports completion', async t => {
  const progress: DownloadProgress[] = [];
  const feed = await openUpdateFeed(selectRelease(release(), '0.1.3')!, value => progress.push(value),
    async () => new Response('short', { headers: { 'Content-Length': '10' } }));
  t.after(() => feed.close());
  await assert.rejects(async () => (await fetch(feed.url + '/update.zip')).text());
  assert.equal(progress.some(value => value.complete), false);
});

test('preparation stays busy until native verification, clears progress and ignores old transfers on retry', async () => {
  const native = new NativeUpdater();
  const reports: ((value: DownloadProgress) => void)[] = [];
  let closed = 0;
  const manager = new UpdateManager({ version: '0.1.3', enabled: true, native,
    fetchRelease: async () => release(), confirm: async () => true, publish: () => {},
    openFeed: async (_, report) => {
      reports.push(report);
      return { url: 'http://127.0.0.1/feed', close() { closed++; } };
    },
  });
  await manager.check();
  await manager.install();
  reports[0]({ received: 3, total: 10 });
  assert.deepEqual(manager.getState().progress, { received: 3, total: 10 });
  reports[0]({ received: 10, total: 10, complete: true });
  await manager.check(true);
  await manager.install();
  assert.equal(manager.getState().status, 'preparing');
  assert.equal(native.installs, 0);
  native.emit('error', new Error('verification failed'));
  assert.equal(closed, 1);
  assert.equal(manager.getState().progress, undefined);
  await manager.install();
  reports[0]({ received: 5 });
  assert.equal(manager.getState().progress, undefined);
  reports[1]({ received: 10, total: 10, complete: true });
  native.emit('update-downloaded');
  assert.equal(closed, 2);
  assert.equal(native.installs, 1);
});
