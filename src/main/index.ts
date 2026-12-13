import { app, autoUpdater, BrowserWindow, dialog, Menu, nativeTheme, net, Notification, screen, webContents } from 'electron';
import type { MenuItemConstructorOptions, WebContents } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node-pty';
import { resolveTheme } from '../shared/terminal-protocol.ts';
import { AttentionBadge } from './attention.ts';
import { PreferencesStore, visibleBounds } from './preferences.ts';
import { SessionManager } from './session-manager.ts';
import { buildShellLaunch, sessionProcessesAsync, shellCurrentDirectory, shellCurrentDirectoriesAsync, terminatePty, usableDirectory } from './shell.ts';
import { registerTerminalIpc } from './terminal-ipc.ts';
import type { MenuAction, RestoredTabs } from '../shared/terminal-protocol.ts';
import { UpdateManager, fetchLatestRelease } from './updates.ts';
import { GitService } from './git.ts';
import { VsCodeDiff } from './vscode-diff.ts';
import { agentSessionOf, processSnapshot } from './agent-sessions.ts';
import { discardSnapshot, takeSnapshot, writeSnapshot } from './restore.ts';
import type { RestoreWindow } from './restore.ts';

// An isolated data directory also makes automated smoke tests non-destructive.
if (process.env.Y_TERM_TEST_DATA) app.setPath('userData', process.env.Y_TERM_TEST_DATA);
app.setName('Y-Term');

const documentPath = join(__dirname, '../renderer/index.html');
const documentUrl = pathToFileURL(documentPath).href;
let preferences: PreferencesStore;
let manager: SessionManager;
let updates: UpdateManager;
const attention = new AttentionBadge(text => app.dock?.setBadge(text));
const git = new GitService();
const vscode = new VsCodeDiff();
// Electron drops click handlers of notifications that are garbage collected.
const notifications = new Set<Notification>();
// Tabs saved before an update restart, handed to each reopened window once.
const restores = new Map<number, RestoredTabs>();

function sendAction(action: MenuAction): void {
  BrowserWindow.getFocusedWindow()?.webContents.send('terminal:action', action);
}

function notifyAttention(contents: WebContents, tab: string, title: string, body: string): void {
  const window = BrowserWindow.fromWebContents(contents);
  // The renderer suppresses viewed tabs; a focused window can contain unseen tabs.
  if (!window) return;
  app.dock?.bounce('informational');
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body });
  notifications.add(notification);
  notification.on('close', () => notifications.delete(notification));
  notification.on('click', () => {
    notifications.delete(notification);
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    window.webContents.send('attention:activate', tab);
  });
  notification.show();
}

function createWindow(restore?: RestoreWindow): void {
  const window = new BrowserWindow({
    ...visibleBounds(restore?.bounds ?? preferences.get().bounds, screen.getAllDisplays().map(d => d.workArea)),
    minWidth: 640, minHeight: 400, title: 'Y-Term',
    backgroundColor: resolveTheme(preferences.get().theme, nativeTheme.shouldUseDarkColors) === 'dark' ? '#101216' : '#faf9f6',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 17 },
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, spellcheck: false,
    },
  });
  const owner = window.webContents.id;
  const publishActivity = () => {
    if (!window.webContents.isDestroyed()) window.webContents.send('window:activity', window.isFocused() && window.isVisible() && !window.isMinimized());
  };
  window.on('focus', publishActivity).on('blur', publishActivity).on('show', publishActivity)
    .on('hide', publishActivity).on('minimize', publishActivity).on('restore', publishActivity);
  if (restore) restores.set(owner, { tabs: restore.tabs, active: restore.active });
  const release = () => { manager.closeOwner(owner); attention.clear(owner); git.disposeOwner(owner); restores.delete(owner); };
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('render-process-gone', release);
  window.on('close', () => {
    try { preferences.save({ ...preferences.get(), bounds: window.getNormalBounds() }); }
    catch (error) { console.error('Could not save window bounds:', error); }
    release();
  });
  window.webContents.on('destroyed', release);
  window.once('ready-to-show', () => window.show());
  void window.loadURL(documentUrl).catch(error => dialog.showErrorBox('Y-Term could not open', String(error)));
}

function setMenu(): void {
  const action = (label: string, accelerator: string, command: MenuAction): MenuItemConstructorOptions => ({ label, accelerator, click: () => sendAction(command) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Y-Term', submenu: [
      { role: 'about' }, { type: 'separator' }, action('Settings…', 'CmdOrCtrl+,', 'settings'),
      { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'Shell', submenu: [
      action('New Tab', 'CmdOrCtrl+T', 'new-tab'),
      { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
      action('Close Tab', 'CmdOrCtrl+W', 'close-tab'),
      { type: 'separator' }, action('Clear Display', 'CmdOrCtrl+K', 'clear'),
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' }, action('Find…', 'CmdOrCtrl+F', 'find')] },
    { label: 'View', submenu: [action('Toggle Sidebar', 'CmdOrCtrl+B', 'toggle-sidebar'), { type: 'separator' }, action('Increase Font Size', 'CmdOrCtrl+Plus', 'zoom-in'), action('Decrease Font Size', 'CmdOrCtrl+-', 'zoom-out'), action('Reset Font Size', 'CmdOrCtrl+0', 'zoom-reset'), { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', submenu: [
      { role: 'minimize' }, { role: 'zoom' }, { type: 'separator' },
      action('Inbox', 'Cmd+J', 'inbox'),
      action('Next Tab', 'Ctrl+Tab', 'next-tab'),
      action('Previous Tab', 'Ctrl+Shift+Tab', 'previous-tab'),
      { ...action('Next Tab', 'Cmd+Shift+]', 'next-tab'), visible: false, acceleratorWorksWhenHidden: true },
      { ...action('Previous Tab', 'Cmd+Shift+[', 'previous-tab'), visible: false, acceleratorWorksWhenHidden: true },
      { type: 'separator' },
      ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map(digit =>
        ({ ...action(digit === 9 ? 'Last Tab' : `Tab ${digit}`, `Cmd+${digit}`, `select-tab-${digit}`), id: `select-tab-${digit}` })),
      { type: 'separator' }, { role: 'front' },
    ] },
  ]));
}

void app.whenReady().then(() => {
  app.dock?.setIcon(join(__dirname, '../../assets/icon.png'));
  preferences = new PreferencesStore(app.getPath('userData'));
  const integrationDirectory = app.isPackaged ? join(process.resourcesPath, 'shell-integration') : join(app.getAppPath(), 'src/shell-integration');
  manager = new SessionManager((size, cwd, nonce) => {
    const launch = buildShellLaunch({ ...preferences.get(), ...(usableDirectory(cwd) ? { cwd } : {}) }, size, process.env, { directory: integrationDirectory, nonce });
    return spawn(launch.file, launch.args, launch.options);
  }, (owner, event) => {
    const contents = webContents.fromId(owner);
    if (contents && !contents.isDestroyed()) contents.send('terminal:event', event);
  }, terminatePty, shellCurrentDirectory);
  updates = new UpdateManager({
    version: app.getVersion(),
    enabled: app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64' && !process.env.Y_TERM_TEST_DATA,
    native: autoUpdater,
    fetchRelease: () => fetchLatestRelease((url, options) => net.fetch(url, options)),
    confirm: async () => {
      const options = {
        type: 'warning' as const, buttons: ['Cancel', 'Update and Restart'], defaultId: 1, cancelId: 0,
        title: 'Update Y-Term?', message: 'Download the update and restart Y-Term?',
        detail: 'When the download finishes, Y-Term restarts and reopens your tabs in their current folders, resuming Claude and Codex sessions. Other running processes will be stopped. Save your work before continuing.',
      };
      const window = BrowserWindow.getFocusedWindow();
      const result = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
      return result.response === 1;
    },
    publish: state => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('updates:state', state);
    },
    beforeRestart: version => {
      const processes = processSnapshot();
      const windows = BrowserWindow.getAllWindows().flatMap(window => {
        const { tabs, active } = manager.tabsOf(window.webContents.id);
        return tabs.length ? [{ bounds: window.getNormalBounds(), active, tabs: tabs.map(({ pid, cwd, agent }) => {
          const resume = agent && cwd && processes ? agentSessionOf(pid, cwd, processes) : undefined;
          return { ...(cwd ? { cwd } : {}), ...(resume ? { resume } : {}) };
        }) }] : [];
      });
      if (windows.length) writeSnapshot(app.getPath('userData'), { version, windows });
    },
    restartFailed: () => discardSnapshot(app.getPath('userData')),
  });
  registerTerminalIpc(manager, preferences, documentUrl, updates, attention, notifyAttention, git, vscode, restores);
  void updates.check();
  // Schedule after completion so slow lookups never accumulate overlapping polls.
  const refreshDirectories = async () => {
    await Promise.all([manager.refreshDirectories(shellCurrentDirectoriesAsync), sessionProcessesAsync().then(processes => {
      if (!processes) return;
      manager.refreshSsh(processes.ssh);
      return manager.refreshAgents(async () => processes.agent);
    })]);
    setTimeout(refreshDirectories, 1000).unref();
  };
  void refreshDirectories();
  setMenu();
  const snapshot = takeSnapshot(app.getPath('userData'), app.getVersion());
  if (snapshot?.windows.length) for (const window of snapshot.windows) createWindow(window);
  else createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
}).catch(error => { dialog.showErrorBox('Y-Term could not start', String(error)); app.quit(); });

app.on('will-quit', () => vscode.dispose());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  const tabCount = manager?.tabCount ?? 0;
  if (tabCount > 1 && !updates?.isInstalling) {
    const response = dialog.showMessageBoxSync({
      type: 'warning',
      buttons: ['Cancel', 'Quit'],
      defaultId: 0,
      cancelId: 0,
      title: 'Quit Y-Term?',
      message: `Quit Y-Term and close ${tabCount} tabs?`,
      detail: 'All terminal sessions will end and running processes will be stopped.',
    });
    if (response !== 1) {
      event.preventDefault();
      return;
    }
  }
  for (const window of BrowserWindow.getAllWindows()) manager?.closeOwner(window.webContents.id);
});
