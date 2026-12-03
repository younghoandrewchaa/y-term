import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';

/** `git status` files get a diff button that opens VS Code; Cmd+click on the path opens the file itself. */
export async function verifyStatusDiff(application: ElectronApplication, page: Page): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'y-term-status-')));
  const bin = join(root, '.bin');
  const log = join(root, '.code-args');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root }).toString();
  const panel = '[role=tabpanel]:not([hidden])';
  const command = async (value: string) => {
    await page.locator(`${panel} .xterm-helper-textarea`).focus();
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
  };
  // A fake `code` records its arguments instead of launching VS Code.
  await mkdir(bin);
  await writeFile(join(bin, 'code'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\n`);
  await chmod(join(bin, 'code'), 0o755);
  await application.evaluate(({ shell }, directory) => {
    const state = { opened: [] as string[], openPath: shell.openPath, path: process.env.PATH };
    (globalThis as unknown as { statusSmoke: typeof state }).statusSmoke = state;
    process.env.PATH = `${directory}:${process.env.PATH ?? ''}`;
    shell.openPath = async path => { state.opened.push(path); return ''; };
  }, bin);
  try {
    git('init', '-q'); git('config', 'user.email', 'smoke@example.invalid'); git('config', 'user.name', 'Smoke');
    await writeFile(join(root, '.gitignore'), '.bin\n.code-args\n');
    await writeFile(join(root, 'changed.txt'), 'base\n'); await writeFile(join(root, 'added.txt'), 'new\n');
    git('add', '.gitignore', 'changed.txt'); git('commit', '-qm', 'base');
    await writeFile(join(root, 'changed.txt'), 'edited\n'); git('add', 'added.txt');
    const original = await page.locator('#active-directory').textContent();
    await command(`cd '${root}' && clear`);
    await command('git status');
    const buttons = page.locator(`${panel} .file-diff`);
    await buttons.first().waitFor();
    assert.equal(await buttons.count(), 1, 'only files with changes to compare get a diff button');
    await page.locator(`${panel} .file-diff[title="Open diff of changed.txt in VS Code"]`).click();
    let args = '';
    for (let i = 0; i < 50 && !args; i++) { try { args = await readFile(log, 'utf8'); } catch { await page.waitForTimeout(100); } }
    const [flag, left, right] = args.trim().split('\n');
    assert.equal(flag, '--diff');
    assert.match(left, /changed \(HEAD\)\.txt$/);
    assert.equal(await readFile(left, 'utf8'), 'base\n');
    assert.equal(right, join(root, 'changed.txt'));

    // The button spans two cells straight after the path, so click a few cells to its left.
    const box = await page.locator(`${panel} .file-actions`).boundingBox();
    assert.ok(box);
    const x = box.x - 3 * box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.waitForTimeout(150);
    await page.keyboard.down('Meta');
    try { await page.mouse.click(x, y); } finally { await page.keyboard.up('Meta'); }
    let opened: string[] = [];
    for (let i = 0; i < 50 && !opened.length; i++) {
      opened = await application.evaluate(() => (globalThis as unknown as { statusSmoke: { opened: string[] } }).statusSmoke.opened);
      if (!opened.length) await page.waitForTimeout(100);
    }
    assert.deepEqual(opened, [join(root, 'changed.txt')], 'Cmd+click opens the file itself');
    await command('cd - > /dev/null && clear');
    await page.waitForFunction(cwd => document.querySelector('#active-directory')?.textContent === cwd, original);
  } finally {
    await application.evaluate(({ shell }) => {
      const state = (globalThis as unknown as { statusSmoke: { openPath: typeof shell.openPath; path?: string } }).statusSmoke;
      shell.openPath = state.openPath;
      process.env.PATH = state.path;
    });
    await rm(root, { recursive: true, force: true });
  }
}
