import assert from 'node:assert/strict';
import type { ElectronApplication, Page } from 'playwright';

/** Real OSC 7501 output → Agents panel, sorting, and keyboard routing. */
export async function verifyAgents(application: ElectronApplication, page: Page): Promise<void> {
  await application.evaluate(({ ipcMain }) => {
    const state = { active: '', listener: (_event: unknown, layout: import('../src/shared/spaces.ts').LiveWorkspace) => {
        const offset = layout.spaces.slice(0, layout.selected).reduce((n, s) => n + s.tabs.length, 0);
        state.active = layout.sessionIds?.[offset + layout.spaces[layout.selected].active] ?? '';
      } };
    (globalThis as any).agentsSmoke = state;
    ipcMain.on('session:layout', state.listener);
  });
  const send = (command: string) => application.evaluate(({ BrowserWindow }, value) =>
    BrowserWindow.getAllWindows()[0].webContents.send('terminal:action', value), command);
  const activeId = () => application.evaluate(() => (globalThis as any).agentsSmoke.active as string);
  const emit = (id: string, body: string) => page.evaluate(({ id, body }) =>
    window.terminal.write(id, `printf '\\033]7501;${body}\\033\\\\'\r`), { id, body });
  const status = (tab: ReturnType<Page['locator']>, expected: string | null) => tab.evaluate((node, expected) => new Promise<void>((resolve, reject) => {
    const matches = () => node.getAttribute('data-agent-status') === expected;
    if (matches()) return resolve();
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error(`Expected status ${expected}, got ${node.getAttribute('data-agent-status')}`)); }, 5000);
    const observer = new MutationObserver(() => { if (matches()) { clearTimeout(timer); observer.disconnect(); resolve(); } });
    observer.observe(node, { attributes: true });
  }), expected);
  const tabIds = () => page.locator('[role=tab]').evaluateAll(tabs => tabs.map(tab => tab.id));
  const openTab = async () => {
    const count = (await tabIds()).length;
    await page.getByRole('button', { name: 'New tab', exact: true }).click();
    await page.waitForFunction(value => document.querySelectorAll('[role=tabpanel][data-ready=true]').length === value, count + 1);
    const tabId = (await page.locator('[role=tab][aria-selected=true]').getAttribute('id'))!;
    return { tabId, sessionId: await activeId(), row: page.locator(`.tab:has(#${tabId})`) };
  };

  const rows = page.locator('.agent-row');
  try {
    const a = await openTab();
    const b = await openTab();
    // Feed a recognised process and real PTY output through the live xterm buffer.
    await application.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.getAllWindows()[0].webContents.send('terminal:event', { type: 'agent', id, agent: 'Codex', agentPid: 200 });
    }, a.sessionId);
    await page.evaluate(id => window.terminal.write(id, "printf 'Working (2s • esc to interrupt)\\n'\r"), a.sessionId);
    await status(a.row, 'working');
    await emit(a.sessionId, 'state=error:app=Codex');
    await status(a.row, 'error');
    await emit(b.sessionId, 'state=blocked:app=claude-code');
    await status(b.row, 'waiting');
    assert.match(await rows.first().innerText(), /Claude Code/);
    assert.equal(await rows.first().locator('use').getAttribute('href'), '#mark-Claude');
    await page.locator('#agent-sort').click();
    assert.match(await rows.first().innerText(), /Codex/);
    await page.locator('#agent-sort').click();
    await page.locator('#agent-toggle').click();
    assert.equal(await rows.first().isVisible(), false);
    await page.locator('#agent-toggle').click();
    await send('next-agent');
    await a.row.locator('[aria-selected=true]').waitFor();
    await send('previous-agent');
    await b.row.locator('[aria-selected=true]').waitFor();
    // An agent animating its title between press and release must not swallow the click.
    const aRow = page.locator(`.agent-row[data-tab="${a.tabId}"]`);
    await aRow.hover();
    await page.mouse.down();
    await application.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.getAllWindows()[0].webContents.send('terminal:event', { type: 'data', id, data: '\x1b]0;Spinner frame\x07' });
    }, a.sessionId);
    await aRow.filter({ hasText: 'Spinner frame' }).waitFor();
    await page.mouse.up();
    await a.row.locator('[aria-selected=true]').waitFor({ timeout: 3000 });
    // Rows hold their places under the pointer, then sort once it leaves.
    const order = () => rows.evaluateAll(items => items.map(item => (item as HTMLElement).dataset.tab));
    assert.deepEqual(await order(), [b.tabId, a.tabId]);
    await emit(b.sessionId, 'state=working:app=claude-code');
    await page.locator(`.agent-row[data-tab="${b.tabId}"] [data-status=Working]`).waitFor();
    assert.deepEqual(await order(), [b.tabId, a.tabId], 'rows must not move while hovered');
    await page.mouse.move(600, 300);
    await page.waitForFunction(id => document.querySelector<HTMLElement>('.agent-row')?.dataset.tab === id, a.tabId, { timeout: 3000 });
    await emit(b.sessionId, 'state=blocked:app=claude-code');
    await status(b.row, 'waiting');
    await page.locator('#agent-waiting').click();
    await b.row.locator('[aria-selected=true]').waitFor();
    for (const tab of [b,a]) {
      await emit(tab.sessionId, 'state=clear');
      await status(tab.row, null);
      await tab.row.hover();
      await tab.row.getByRole('button', { name: 'Close tab' }).click();
    }
    await page.locator('#agents').waitFor({ state: 'hidden' });
  } finally {
    await application.evaluate(({ ipcMain }) => {
      ipcMain.removeListener('session:layout', (globalThis as any).agentsSmoke.listener);
      delete (globalThis as any).agentsSmoke;
    });
  }
}
