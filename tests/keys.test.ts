import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeyStore, type Cipher } from '../src/main/keys.ts';

function fakeCipher() {
  const state = { available: true, denied: false, calls: 0 };
  const use = () => { state.calls++; if (state.denied) throw new Error('denied'); };
  const cipher: Cipher = {
    available: async () => { state.calls++; return state.available; },
    encrypt: async text => { use(); return Buffer.from(Buffer.from(text).map(byte => byte ^ 0x5a)); },
    decrypt: async data => { use(); return Buffer.from(data.map(byte => byte ^ 0x5a)).toString(); },
  };
  return { state, cipher };
}
async function withStore(run: (directory: string, fake: ReturnType<typeof fakeCipher>, open: () => KeyStore) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'y-term-keys-'));
  const fake = fakeCipher();
  try { await run(directory, fake, () => new KeyStore(directory, fake.cipher)); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

test('stores keys encrypted and lists only their names', () => withStore(async (directory, _fake, open) => {
  const store = open();
  await store.add('NPM_TOKEN', '  npm_secret\n');
  await store.add('API_KEY', 'abc');
  assert.deepEqual(await store.list(), { names: ['API_KEY', 'NPM_TOKEN'] });
  const path = join(directory, 'keys.enc');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(path, 'latin1'), /npm_secret|NPM_TOKEN/);
  assert.deepEqual(readdirSync(directory), ['keys.enc']);
  const reopened = open();
  await reopened.list();
  assert.deepEqual(reopened.environment(), { API_KEY: 'abc', NPM_TOKEN: 'npm_secret' });
  assert.equal(await reopened.value('NPM_TOKEN'), 'npm_secret');
}));

test('does not touch the Keychain until a key is stored', () => withStore(async (_directory, { state }, open) => {
  const store = open();
  assert.deepEqual(await store.list(), { names: [] });
  assert.equal(state.calls, 0);
}));

test('replaces and deletes keys, removing the file with the last one', () => withStore(async (directory, _fake, open) => {
  const store = open();
  await store.add('TOKEN', 'old');
  await assert.rejects(store.add('TOKEN', 'new'), /already/);
  await store.replace('TOKEN', 'new');
  assert.equal(await store.value('TOKEN'), 'new');
  await assert.rejects(store.replace('MISSING', 'x'), /no longer/);
  await store.remove('TOKEN', async () => true);
  assert.deepEqual(store.environment(), {});
  assert.equal(existsSync(join(directory, 'keys.enc')), false);
}));

test('keeps every key when changes overlap', () => withStore(async (_directory, _fake, open) => {
  const store = open();
  await Promise.all(['A', 'B', 'C'].map(name => store.add(name, name)));
  const reopened = open();
  assert.deepEqual(await reopened.list(), { names: ['A', 'B', 'C'] });
}));

test('rejects unsafe names and values without quoting the value', () => withStore(async (_directory, _fake, open) => {
  const store = open();
  for (const name of ['', '1KEY', 'MY-KEY', 'A B', 'A=B', 'A\n', null, 'A'.repeat(129)]) await assert.rejects(store.add(name, 'x'), /name/i);
  for (const name of ['PATH', 'HOME', 'SHELL', 'TERM', 'ZDOTDIR', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'DYLD_INSERT_LIBRARIES', 'Y_TERM_X']) {
    await assert.rejects(store.add(name, 'x'), /reserved/);
  }
  for (const value of ['', '  ', 'top\nsecret', 'top\0secret', 7, 'x'.repeat(8193)]) {
    await assert.rejects(store.add('KEY', value), (error: Error) => /value/i.test(error.message) && !error.message.includes('secret'));
  }
  assert.deepEqual(await store.list(), { names: [] });
}));

test('never saves plain text when encryption is unavailable', () => withStore(async (directory, { state }, open) => {
  state.available = false;
  const store = open();
  await assert.rejects(store.add('KEY', 'x'), /Keychain/);
  assert.deepEqual(readdirSync(directory), []);
  assert.deepEqual(store.environment(), {});
}));

test('keeps an unreadable file and blocks edits until retry or reset', () => withStore(async (directory, { state }, open) => {
  await open().add('KEY', 'x');
  const path = join(directory, 'keys.enc');
  const saved = readFileSync(path);
  state.denied = true;
  const store = open();
  assert.match((await store.list()).error!, /unlock/);
  assert.deepEqual(store.environment(), {});
  await assert.rejects(store.add('OTHER', 'y'), /unlock/);
  await assert.rejects(store.remove('KEY', async () => true), /unlock/);
  assert.deepEqual(readFileSync(path), saved);
  state.denied = false;
  assert.deepEqual(await store.retry(), { names: ['KEY'] });
  assert.deepEqual(store.environment(), { KEY: 'x' });

  writeFileSync(path, 'damaged secret');
  const damaged = open();
  const { error } = await damaged.list();
  assert.ok(error && !error.includes('secret'));
  assert.deepEqual(await damaged.reset(), { names: [] });
  await damaged.add('NEW', 'z');
  assert.deepEqual(damaged.environment(), { NEW: 'z' });
}));

test('deletion cannot discard a replacement made during confirmation', () => withStore(async (_directory, _fake, open) => {
  const store = open();
  await store.add('TOKEN', 'old');
  await assert.rejects(store.remove('TOKEN', async () => {
    await store.replace('TOKEN', 'new');
    return true;
  }), /changed/);
  assert.equal(await open().value('TOKEN'), 'new');
}));

test('counts UTF-8 environment bytes before saving adds and replacements', () => withStore(async (_directory, _fake, open) => {
  const store = open();
  const large = '한'.repeat(8192);
  for (let i = 0; i < 26; i++) await store.add('KEY_' + i, large);
  await store.add('TOKEN', 'small');
  await assert.rejects(store.add('EXTRA', large), /640 KiB/);
  await assert.rejects(store.replace('TOKEN', large), /640 KiB/);
  assert.equal(store.environment().TOKEN, 'small');
  assert.equal(await open().value('TOKEN'), 'small');
}));
