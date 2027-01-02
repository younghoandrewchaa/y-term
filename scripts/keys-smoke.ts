import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import type { ElectronApplication } from 'playwright';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeSmokeApplication } from './smoke-cleanup.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'y-term-keys-')));
const data = join(root, 'data'), zdotdir = join(root, 'zdotdir');
for (const directory of [data, zdotdir]) mkdirSync(directory);
writeFileSync(join(zdotdir, '.zshrc'), '');
const { Y_SMOKE_TOKEN: _unset, ...inherited } = process.env;
const env = { ...inherited, Y_TERM_TEST_DATA: data, SHELL: '/bin/zsh', ZDOTDIR: zdotdir } as Record<string, string>;
// The mock keychain keeps the test away from the real Keychain and its prompts.
const launch = () => electron.launch({ args: ['.', '--use-mock-keychain'], env });
const shots = process.env.Y_TERM_SCREENSHOTS;

async function start(application: ElectronApplication) {
  const page = await application.firstWindow();
  page.setDefaultTimeout(10_000);
  await page.waitForFunction(() => document.querySelector('[role=tabpanel]')?.getAttribute('data-ready') === 'true');
  // Never read or change the developer's own clipboard, and accept confirmations.
  await application.evaluate(({ BrowserWindow, clipboard, dialog }) => {
    clipboard.writeText = (async (text: string) => { (globalThis as any).copied = text; }) as any;
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any;
    BrowserWindow.prototype.isFocused = () => true;
  });
  const open = () => application.evaluate(({ BrowserWindow, Menu }) => {
    const item = Menu.getApplicationMenu()!.items[0].submenu!.items.find(entry => entry.label === 'Keys & Tokens…');
    if (!item) throw new Error('Missing menu item');
    BrowserWindow.getAllWindows()[0].webContents.send('terminal:action', 'keys');
  });
  const shellValue = async (file: string) => {
    const output = join(root, file);
    await page.locator('[role=tabpanel]:not([hidden]) .xterm-helper-textarea').focus();
    await page.keyboard.type(`print -r -- "[$Y_SMOKE_TOKEN]" > ${output}`);
    await page.keyboard.press('Enter');
    const deadline = Date.now() + 10_000;
    while (!(existsSync(output) && readFileSync(output, 'utf8')) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    return readFileSync(output, 'utf8').trim();
  };
  const newTab = async () => {
    const count = await page.getByRole('tab').count();
    await page.locator('#new-tab').click();
    await page.waitForFunction(total => document.querySelectorAll('[role=tabpanel][data-ready=true]').length > total, count);
  };
  return { page, open, shellValue, newTab };
}

try {
  let application = await launch();
  try {
    const { page, open, shellValue, newTab } = await start(application);
    await open();
    const add = async (name: string, value: string) => {
      await page.locator('#keys-form [name=name]').fill(name);
      await page.locator('#keys-form [name=value]').fill(value);
      await page.locator('#keys-submit').click();
    };
    await add('PATH', 'x');
    await page.waitForFunction(() => document.getElementById('keys-error')?.textContent === 'PATH is reserved. Choose another name.');
    await add('Y_SMOKE_TOKEN', 'first-secret');
    await page.getByRole('button', { name: 'Copy Y_SMOKE_TOKEN' }).click();
    await page.waitForFunction(() => document.getElementById('keys-message')?.textContent === 'Copied Y_SMOKE_TOKEN.');
    assert.equal(await application.evaluate(() => (globalThis as any).copied), 'first-secret');
    await page.getByRole('button', { name: 'Replace Y_SMOKE_TOKEN' }).click();
    assert.equal(await page.locator('#keys-form [name=value]').inputValue(), '', 'the old value is never shown');
    await page.locator('#keys-form [name=value]').fill('second-secret');
    await page.locator('#keys-submit').click();
    await page.waitForFunction(() => document.getElementById('keys-message')?.textContent?.startsWith('Replaced'));
    if (shots) for (const theme of ['dark', 'light']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await page.screenshot({ path: join(shots, `keys-${theme}.png`) });
    }
    await page.locator('#keys-done').click();
    assert.equal(await shellValue('open-tab'), '[]', 'an open tab does not change');
    await newTab();
    assert.equal(await shellValue('new-tab'), '[second-secret]');
    assert.doesNotMatch(readFileSync(join(data, 'keys.enc'), 'latin1'), /second-secret|Y_SMOKE_TOKEN/);
  } finally { await closeSmokeApplication(application); }

  application = await launch();
  try {
    const { page, open, shellValue } = await start(application);
    assert.equal(await shellValue('relaunch'), '[second-secret]', 'the first tab after a relaunch has the key');
    await open();
    await page.getByRole('button', { name: 'Delete Y_SMOKE_TOKEN' }).click();
    await page.locator('#keys-empty').waitFor();
    assert.equal(existsSync(join(data, 'keys.enc')), false);
  } finally { await closeSmokeApplication(application); }

  writeFileSync(join(data, 'keys.enc'), 'damaged');
  application = await launch();
  try {
    const { page, open, shellValue } = await start(application);
    await page.waitForFunction(() => document.getElementById('message')?.textContent?.startsWith('Stored keys could not be unlocked'));
    assert.equal(await shellValue('locked'), '[]', 'tabs still open');
    await open();
    await page.locator('#keys-retry').click();
    await page.waitForFunction(() => document.getElementById('keys-error')?.textContent?.includes('could not unlock'));
    assert.equal(readFileSync(join(data, 'keys.enc'), 'utf8'), 'damaged');
    await page.locator('#keys-reset').click();
    await page.locator('#keys-form').waitFor();
    assert.equal(existsSync(join(data, 'keys.enc')), false);
  } finally { await closeSmokeApplication(application); }
  console.log('Keys smoke test passed.');
} finally { rmSync(root, { recursive: true, force: true }); }
