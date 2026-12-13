import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeSmokeApplication } from './smoke-cleanup.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'y-term-restore-')));
const data = join(root, 'data'), zdotdir = join(root, 'zdotdir'), output = join(root, 'claude-args');
const first = join(root, 'alpha'), second = join(root, 'beta');
for (const directory of [data, zdotdir, first, second]) mkdirSync(directory);
// A shell function stands in for Claude so the smoke test never starts a real agent.
writeFileSync(join(zdotdir, '.zshrc'), `claude() { print -r -- "$PWD $*" > ${JSON.stringify(output)} }\n`);
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const id = '0b6c2f0e-3d4a-4c1b-9e8f-1a2b3c4d5e6f';
const snapshot = join(data, 'restore-after-update.json');
writeFileSync(snapshot, JSON.stringify({ version, windows: [{
  bounds: { x: 40, y: 40, width: 1000, height: 700 }, active: 1,
  tabs: [{ cwd: first }, { cwd: second, resume: { agent: 'claude', id } }],
}] }));
const env = { ...process.env, Y_TERM_TEST_DATA: data, SHELL: '/bin/zsh', ZDOTDIR: zdotdir };

try {
  let application = await electron.launch({ args: ['.'], env });
  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.querySelectorAll('[role=tabpanel][data-ready=true]').length === 2);
    assert.equal(existsSync(snapshot), false, 'the snapshot is used only once');
    assert.deepEqual(await page.getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.querySelector('.tab-directory')?.textContent)), ['alpha', 'beta']);
    assert.equal(await page.getByRole('tab').nth(1).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#active-directory').textContent(), second);
    await page.waitForFunction(() => document.getElementById('message')?.textContent?.startsWith('Restored 1 Space'));
    assert.equal(await page.locator('#message').textContent(), 'Restored 1 Space · 2 tabs');
    const deadline = Date.now() + 10_000;
    while (!existsSync(output) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(readFileSync(output, 'utf8').trim(), `${second} --resume ${id}`);
    const closed = application.waitForEvent('close');
    await application.evaluate(({ app, dialog }) => {
      dialog.showMessageBoxSync = () => 1;
      app.quit();
    }).catch(() => {});
    await closed;
  } finally { if (application.windows().length) await closeSmokeApplication(application); }

  application = await electron.launch({ args: ['.'], env });
  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.querySelector('[role=tabpanel]')?.getAttribute('data-ready') === 'true');
    assert.equal(await page.getByRole('tab').count(), 2, 'a normal launch restores both tabs');
    page.setDefaultTimeout(8000);
    const name = async (value: string) => {
      await page.locator('.rename').fill(value);
      await page.locator('.rename').press('Enter');
    };
    const tab = page.getByRole('tab').last();
    const originalId = await tab.getAttribute('id');
    await tab.dblclick();
    await name('Review');
    await page.locator('#new-space').click();
    await name('Client');
    await page.waitForFunction(() => document.querySelectorAll('[data-ready=true]').length === 3);
    const rows = page.locator('.space');
    const bindings = await application.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu()!.items.find(item => item.label === 'Window')!.submenu!.items;
      return ['Previous Space', 'Next Space'].map(label => items.find(item => item.label === label)?.accelerator);
    });
    assert.deepEqual(bindings, ['Cmd+Alt+[', 'Cmd+Alt+]']);
    await rows.first().click();
    assert.equal(await tab.getAttribute('aria-selected'), 'true');
    await page.locator('.tab').last().dragTo(rows.nth(1));
    assert.equal(await page.getByRole('tab').count(), 1);
    await rows.nth(1).click();
    assert.equal(await tab.getAttribute('id'), originalId, 'moving keeps the same live terminal');
    assert.equal(await tab.locator('.tab-label').textContent(), 'Review');
    await rows.first().click();
    const closed = application.waitForEvent('close');
    await application.evaluate(({ app, dialog }) => {
      dialog.showMessageBoxSync = () => 1;
      app.quit();
    }).catch(() => {});
    await closed;
  } finally { if (application.windows().length) await closeSmokeApplication(application); }
  application = await electron.launch({ args: ['.'], env });
  try {
    const page = await application.firstWindow();
    page.setDefaultTimeout(8000);
    await page.locator('[data-ready=true]').first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('.space-name').first().textContent(), 'Default');
    assert.equal(await page.locator('[role=tabpanel]').count(), 1, 'other Spaces stay dormant');
    assert.deepEqual(await page.locator('.space-count').allTextContents(), ['1', '2']);
    await page.locator('.space').nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-ready=true]').length === 3);
    assert.equal(await page.locator('.tab-label').last().textContent(), 'Review');
    const rows = page.locator('.space');
    const review = page.locator('.tab').last();
    await review.locator('[role=tab]').click();
    await page.keyboard.type("printf '\\033]7501;state=blocked\\033\\\\'");
    await page.keyboard.press('Enter');
    await rows.nth(1).locator('[data-status=Blocked]').waitFor({ state: 'attached' });
    await rows.first().click();
    await page.locator('#inbox').click();
    assert.match(await page.locator('#active-title').innerText(), /Client.*Review/);
    await page.locator('#inbox-go').click();
    assert.equal(await rows.nth(1).getAttribute('aria-current'), 'true');
    assert.equal(await review.locator('[role=tab]').getAttribute('aria-selected'), 'true');
    await rows.first().click({ button: 'right' });
    await page.getByText('Change Icon and Colour…').click();
    await page.getByRole('button', { name: 'Diamond' }).click();
    await page.getByRole('button', { name: 'Green' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    assert.equal(await rows.first().locator('svg').evaluate(node => node.style.color), 'var(--green)');
    await rows.first().click();
    await page.locator('.tab-close').click();
    await page.locator('#empty-state').waitFor();
    assert.equal(await page.locator('.space').count(), 2);
  } finally { await closeSmokeApplication(application); }
  console.log('Restore smoke test passed.');
} finally { rmSync(root, { recursive: true, force: true }); }
