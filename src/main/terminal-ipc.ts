import { BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import { notificationText } from '../shared/attention.ts';
import type { AttentionBadge } from './attention.ts';
import type { PreferencesStore } from './preferences.ts';
import type { KeyStore } from './keys.ts';
import type { SessionManager } from './session-manager.ts';
import { isSafeExternalUrl, isTrustedFrame } from './security.ts';
import type { UpdateManager } from './updates.ts';
import { homedir } from 'node:os';
import { isAbsolute, sep } from 'node:path';
import { findFileLink, openFileLink } from './file-links.ts';
import type { GitService } from './git.ts';
import type { VsCodeDiff } from './vscode-diff.ts';
import type { Workspace, LiveWorkspace } from '../shared/spaces.ts';
import { usableDirectory } from './shell.ts';

export function registerTerminalIpc(manager: SessionManager, preferences: PreferencesStore, documentUrl: string, updates: UpdateManager,
  badge: AttentionBadge, notify: (sender: WebContents, tab: string, title: string, body: string) => void, git: GitService, vscode: VsCodeDiff, restores: Map<number, Workspace>,
  layoutChanged: (owner: number, layout: LiveWorkspace) => void, settingsChanged: () => void, keys: KeyStore): void {
  function owner(event: IpcMainEvent | IpcMainInvokeEvent): number {
    if (!BrowserWindow.fromWebContents(event.sender) || !isTrustedFrame(event.senderFrame?.url, documentUrl, event.senderFrame === event.sender.mainFrame)) {
      throw new Error('Untrusted terminal request.');
    }
    return event.sender.id;
  }
  ipcMain.handle('window:activity', event => {
    owner(event);
    const window = BrowserWindow.fromWebContents(event.sender);
    return !!window && window.isFocused() && window.isVisible() && !window.isMinimized();
  });
  ipcMain.handle('updates:get', event => { owner(event); return updates.getState(); });
  ipcMain.handle('updates:check', async event => { owner(event); await updates.check(true); return updates.getState(); });
  ipcMain.handle('updates:install', event => { owner(event); return updates.install(); });
  ipcMain.handle('terminal:create', async (event, size, sourceId, cwd) => {
    const ownerId = owner(event);
    // At launch the keys may still be unlocking, and restored tabs need them too.
    await keys.list();
    if (event.sender.isDestroyed()) throw new Error('The window has closed.');
    const id = manager.create(ownerId, size, sourceId, cwd);
    void updates.check();
    return id;
  });
  ipcMain.handle('terminal:close', (event, id) => manager.close(owner(event), id));
  ipcMain.handle('session:can-resume', (event, cwd) => {
    owner(event);
    return preferences.get().resumeAgents && usableDirectory(cwd);
  });
  ipcMain.handle('session:take-restore', event => {
    const id = owner(event);
    const restored = restores.get(id);
    restores.delete(id);
    return restored;
  });
  ipcMain.handle('preferences:get', event => { owner(event); return preferences.get(); });
  ipcMain.handle('preferences:save', (event, value) => {
    owner(event);
    // Window placement belongs to the main process, not renderer preferences.
    const before = preferences.get();
    const saved = preferences.save({ ...before, ...value, bounds: before.bounds });
    const startupChanged = before.restoreSpaces !== saved.restoreSpaces || before.resumeAgents !== saved.resumeAgents;
    if (startupChanged) {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('preferences:startup', saved.restoreSpaces, saved.resumeAgents);
      settingsChanged();
    }
    return saved;
  });
  ipcMain.handle('keys:list', event => { owner(event); return keys.list(); });
  ipcMain.handle('keys:add', (event, name, value) => { owner(event); return keys.add(name, value); });
  ipcMain.handle('keys:replace', (event, name, value) => { owner(event); return keys.replace(name, value); });
  ipcMain.handle('keys:retry', event => { owner(event); return keys.retry(); });
  ipcMain.handle('keys:copy', async (event, name) => {
    owner(event);
    if (!BrowserWindow.fromWebContents(event.sender)?.isFocused()) throw new Error('Focus this window to copy a key.');
    await clipboard.writeText(await keys.value(name));
  });
  ipcMain.handle('keys:delete', async (event, name) => {
    owner(event);
    const list = await keys.list();
    if (!list.names.includes(name)) return list;
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender)!, {
      type: 'warning', buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0,
      message: `Delete ${name}?`, detail: 'The stored value cannot be recovered. Tabs that are already open keep it until they close.',
    });
    return response === 1 ? keys.remove(name) : list;
  });
  ipcMain.handle('keys:reset', async event => {
    owner(event);
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender)!, {
      type: 'warning', buttons: ['Cancel', 'Delete All Keys'], defaultId: 0, cancelId: 0,
      message: 'Delete all stored keys and start again?', detail: 'Y-Term cannot unlock them now. After this they cannot be recovered.',
    });
    return response === 1 ? keys.reset() : keys.list();
  });
  ipcMain.handle('terminal:open-link', async (event, value) => {
    owner(event);
    if (!isSafeExternalUrl(value)) throw new Error('Only HTTP and HTTPS links can be opened.');
    await shell.openExternal(value);
  });
  const locator = (ownerId: number, cwd: string | undefined) => async (path: string) => {
    try { return cwd ? await git.locate(ownerId, cwd, path) : undefined; }
    catch (error) { console.error('Could not search for file:', error); return undefined; }
  };
  ipcMain.handle('terminal:open-file', async (event, id, value) => {
    const ownerId = owner(event);
    const cwd = manager.directory(ownerId, id);
    await openFileLink(value, cwd, homedir(), path => shell.openPath(path), locator(ownerId, cwd));
  });
  ipcMain.handle('terminal:diff-file', async (event, id, value) => {
    const ownerId = owner(event);
    const cwd = manager.directory(ownerId, id);
    const path = await findFileLink(value, cwd, homedir(), locator(ownerId, cwd));
    const baseline = await git.baseline(ownerId, path);
    if (!baseline) throw new Error('This file has no changes to compare.');
    if (!await vscode.open(path, baseline.label, baseline.content)) {
      throw new Error('VS Code’s code command was not found. Install it from VS Code’s Command Palette.');
    }
  });
  ipcMain.handle('terminal:branches', async (event, id) => {
    const ownerId = owner(event);
    const cwd = manager.directory(ownerId, id);
    return cwd ? await git.branches(ownerId, cwd) : undefined;
  });
  ipcMain.handle('terminal:copy-text', async (event, text) => {
    owner(event);
    if (!BrowserWindow.fromWebContents(event.sender)?.isFocused()) return;
    if (typeof text !== 'string' || !text || text.length > 1_050_000 || text.includes('\0')) throw new Error('Invalid clipboard text.');
    await clipboard.writeText(text);
  });
  ipcMain.handle('terminal:copy-branch', async (event, name) => {
    owner(event);
    if (typeof name !== 'string' || !name || /\s|[\x00-\x1f\x7f]/.test(name)) throw new Error('Invalid branch.');
    await clipboard.writeText(name);
  });
  // The root came from 'terminal:branches'; Git checks the branch again before deleting it.
  ipcMain.handle('terminal:delete-branch', async (event, root, name) => {
    const ownerId = owner(event);
    if (typeof root !== 'string' || !isAbsolute(root) || typeof name !== 'string' || !name || name.startsWith('-')) throw new Error('Invalid branch.');
    const window = BrowserWindow.fromWebContents(event.sender)!;
    const confirm = async (message: string, detail: string, action: string) => (await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', action], defaultId: 0, cancelId: 0, message, detail,
    })).response === 1;
    const unmerged = () => confirm(`Branch ${name} is not fully merged.`, 'Commits that are only on this branch will be lost. Delete it anyway with git branch -D?', 'Force Delete');
    const tree = await git.linkedWorktree(ownerId, root, name);
    if (!tree) {
      if (!await confirm(`Delete branch ${name}?`, `Runs git branch -d in ${root}.`, 'Delete')) return false;
      if (await git.deleteBranch(ownerId, root, name, false) === 'deleted') return true;
      if (!await unmerged()) return false;
      return await git.deleteBranch(ownerId, root, name, true) === 'deleted';
    }
    if (tree.locked) throw new Error(`The worktree at ${tree.path} is locked. Run git worktree unlock to delete it.`);
    const open = manager.directories().some(cwd => cwd === tree.path || cwd.startsWith(tree.path + sep));
    if (!await confirm(`Delete branch ${name} and its worktree?`, `Runs git worktree remove ${tree.path}, then git branch -d in ${root}.`
      + (open ? '\n\nA Y-Term tab is open in this worktree. Its shell will be left in a deleted folder.' : ''), 'Delete')) return false;
    // Ask every question before removing anything, so cancelling leaves both the worktree and the branch.
    const changed = await git.worktreeChanged(ownerId, tree);
    if (changed && !await confirm(`The worktree for ${name} contains local changes or files.`,
      `Modified, untracked and ignored files in ${tree.path} will be lost. Remove it anyway with git worktree remove --force?`, 'Force Remove')) return false;
    const merged = await git.branchMerged(ownerId, root, name);
    if (!merged && !await unmerged()) return false;
    await git.removeWorktree(ownerId, root, tree, changed);
    if (await git.deleteBranch(ownerId, root, name, !merged) === 'deleted') return true;
    if (!await unmerged()) return false;
    return await git.deleteBranch(ownerId, root, name, true) === 'deleted';
  });
  ipcMain.handle('terminal:confirm-close', async (event, agent) => {
    owner(event);
    const name = typeof agent === 'string' && /^[A-Za-z0-9_.+-]{1,32}$/.test(agent) ? agent : 'The agent';
    const window = BrowserWindow.fromWebContents(event.sender)!;
    return (await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', 'Close Tab'], defaultId: 0, cancelId: 0,
      message: 'Close this tab while the agent is working?',
      detail: `${name} is still working in this tab. Closing it ends the shell and stops the agent.`,
    })).response === 1;
  });
  const listen = (channel: string, handler: (event: IpcMainEvent, ...args: any[]) => void) => {
    ipcMain.on(channel, (event, ...args) => {
      try { owner(event); handler(event, ...args); }
      catch { /* Ignore stale/invalid fire-and-forget input; never crash main. */ }
    });
  };
  listen('terminal:ready', (event, id) => manager.ready(event.sender.id, id));
  listen('terminal:write', (event, id, data, binary) => manager.write(event.sender.id, id, data, binary));
  listen('terminal:resize', (event, id, cols, rows) => manager.resize(event.sender.id, id, cols, rows));
  listen('terminal:ack', (event, id, sequence) => manager.ack(event.sender.id, id, sequence));
  listen('session:layout', (event, layout) => layoutChanged(event.sender.id, layout));
  listen('attention:count', (event, count) => badge.set(event.sender.id, count));
  listen('attention:notify', (event, tab, title, body) => {
    if (typeof tab !== 'string' || !/^tab-\d+$/.test(tab)) return;
    notify(event.sender, tab, notificationText(title, 'Y-Term'), notificationText(body, 'Needs your attention'));
  });
}
