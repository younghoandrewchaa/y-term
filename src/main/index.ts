import { app, autoUpdater, BrowserWindow, dialog, Menu, nativeTheme, net, Notification, safeStorage, screen, webContents } from 'electron';
import type { MenuItemConstructorOptions, WebContents } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node-pty';
import { resolveTheme } from '../shared/terminal-protocol.ts';
import { AttentionBadge } from './attention.ts';
import { PreferencesStore, visibleBounds } from './preferences.ts';
import { KeyStore } from './keys.ts';
import { SessionManager } from './session-manager.ts';
import { buildShellLaunch, sessionProcessesAsync, shellCurrentDirectory, shellCurrentDirectoriesAsync, terminatePty, usableDirectory } from './shell.ts';
import { registerTerminalIpc } from './terminal-ipc.ts';
import type { MenuAction, RestoredTab } from '../shared/terminal-protocol.ts';
import { openUpdateFeed } from './update-feed.ts';
import { UpdateManager, fetchLatestRelease } from './updates.ts';
import { GitService } from './git.ts';
import { VsCodeDiff } from './vscode-diff.ts';
import { agentSessionOf, processSnapshot } from './agent-sessions.ts';
import { migrate, type LiveWorkspace, type Workspace } from '../shared/spaces.ts';
import { saveWorkspace, loadWorkspace, validateWorkspace, discardSnapshot, takeSnapshot, writeSnapshot } from './restore.ts';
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
const restores = new Map<number, Workspace>();
const layouts = new Map<number, LiveWorkspace>();
let quitting = false;
let lastClosed: RestoreWindow | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const conversations = new Map<string, { pid: number; cwd: string; resume: RestoredTab['resume'] }>();

function capture(fresh: boolean, exclude?: number): RestoreWindow[] {
  let processes: string | undefined;
  const resumeAgents = preferences.get().resumeAgents;
  const live = new Set<string>();
  const windows = BrowserWindow.getAllWindows().flatMap(window => {
    const owner = window.webContents.id;
    const layout = layouts.get(owner);
    if (!layout || owner === exclude) return [];
    const { spaces, selected } = validateWorkspace(layout);
    let index = 0;
    for (const space of spaces) for (const tab of space.tabs) {
      const id = layout.sessionIds?.[index++];
      if (!resumeAgents) delete tab.resume;
      if (!id) continue; // Unvisited Spaces still own their saved conversations.
      const session = manager.snapshotSession(owner, id, fresh);
      if (session?.cwd) tab.cwd = session.cwd;
      if (!resumeAgents || !session?.agent || !tab.cwd) continue;
      live.add(id);
      const pid = session.agentPid ?? session.pid;
      const cached = conversations.get(id);
      if (!fresh && cached?.pid === pid && cached.cwd === tab.cwd) tab.resume = cached.resume;
      else {
        processes ??= processSnapshot();
        tab.resume = processes ? agentSessionOf(session.pid, tab.cwd, processes) : undefined;
        if (tab.resume) conversations.set(id, { pid, cwd: tab.cwd, resume: tab.resume });
      }
    }
    return [{ bounds: window.getNormalBounds(), spaces, selected }];
  });
  for (const id of conversations.keys()) if (!live.has(id)) conversations.delete(id);
  return windows;
}

function persist(fresh = false, exclude?: number, captured?: RestoreWindow[]): void {
  clearTimeout(saveTimer);
  const directory = app.getPath('userData');
  try {
    if (!preferences.get().restoreSpaces) { saveWorkspace(directory); return; }
    const windows = captured ?? capture(fresh, exclude);
    if (windows.length) saveWorkspace(directory, { version: app.getVersion(), windows });
  } catch (error) { console.error('Could not save Spaces:', error); }
}
function scheduleSave(): void {
  if (quitting) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => persist(), 300);
}
function layoutChanged(owner: number, value: LiveWorkspace): void {
  if (quitting) return;
  const layout = validateWorkspace(value);
  const sessionIds = value.sessionIds;
  if (!Array.isArray(sessionIds) || sessionIds.length !== layout.spaces.flatMap(s => s.tabs).length) return;
  layouts.set(owner, { ...layout, sessionIds });
  scheduleSave();
}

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
  lastClosed = undefined;
  if (restore) {
    const layout = validateWorkspace(migrate(restore));
    restores.set(owner, layout);
    layouts.set(owner, layout);
  }
  window.on('move', scheduleSave).on('resize', scheduleSave);
  const release = () => { manager.closeOwner(owner); attention.clear(owner); git.disposeOwner(owner); restores.delete(owner); };
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('render-process-gone', release);
  window.on('close', event => {
    if (!quitting && !updates.isInstalling) {
      const last = BrowserWindow.getAllWindows().length === 1;
      if (!last && dialog.showMessageBoxSync(window, {
        type: 'warning', buttons: ['Cancel', 'Close Window'], defaultId: 0, cancelId: 0,
        message: 'Remove this window and all its Spaces?', detail: 'All running processes in this window will stop.',
      }) !== 1) { event.preventDefault(); return; }
      if (last) {
        lastClosed = capture(true)[0];
        persist(false, undefined, lastClosed ? [lastClosed] : []);
      } else persist(false, owner);
    }
    layouts.delete(owner);
    try { preferences.save({ ...preferences.get(), bounds: window.getNormalBounds() }); }
    catch (error) { console.error('Could not save window bounds:', error); }
    release();
  });
  window.webContents.on('destroyed', release);
  window.once('ready-to-show', () => window.show());
  void window.loadURL(documentUrl).catch(error => dialog.showErrorBox('Y-Term could not open', String(error)));
}

function setMenu(): void {
  const action = (label: string, accelerator: string | undefined, command: MenuAction): MenuItemConstructorOptions => ({ label, accelerator, click: () => sendAction(command) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Y-Term', submenu: [
      { role: 'about' }, { type: 'separator' }, action('Settings…', 'CmdOrCtrl+,', 'settings'), action('Keys & Tokens…', undefined, 'keys'),
      { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'Shell', submenu: [
      action('New Space', 'CmdOrCtrl+Shift+N', 'new-space'),
      action('New Tab', 'CmdOrCtrl+T', 'new-tab'),
      { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
      action('Close Tab', 'CmdOrCtrl+W', 'close-tab'),
      { type: 'separator' }, action('Clear Display', 'CmdOrCtrl+K', 'clear'),
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' }, action('Find…', 'CmdOrCtrl+F', 'find')] },
    { label: 'View', submenu: [action('Toggle Sidebar', 'CmdOrCtrl+B', 'toggle-sidebar'), { type: 'separator' }, action('Increase Font Size', 'CmdOrCtrl+Plus', 'zoom-in'), action('Decrease Font Size', 'CmdOrCtrl+-', 'zoom-out'), action('Reset Font Size', 'CmdOrCtrl+0', 'zoom-reset'), { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', submenu: [
      { role: 'minimize' }, { role: 'zoom' }, { type: 'separator' },
      action('Next Agent Needing Attention', 'Cmd+J', 'next-agent'),
      action('Previous Agent Needing Attention', 'Cmd+Shift+J', 'previous-agent'),
      action('Next Space', 'Cmd+Alt+]', 'next-space'),
      action('Previous Space', 'Cmd+Alt+[', 'previous-space'),
      ...Array.from({ length: 9 }, (_, i) => action(`Space ${i+1}`, `Cmd+Alt+${i+1}`, `select-space-${i+1}`)),
      { type: 'separator' },
      action('Next Tab', 'Ctrl+Tab', 'next-tab'),
      action('Previous Tab', 'Ctrl+Shift+Tab', 'previous-tab'),
      { ...action('Next Tab', 'Cmd+Shift+]', 'next-tab'), visible: false, acceleratorWorksWhenHidden: true },
      { ...action('Previous Tab', 'Cmd+Shift+[', 'previous-tab'), visible: false, acceleratorWorksWhenHidden: true },
      { type: 'separator' },
      ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map(digit =>
        ({ ...action(digit === 9 ? 'Last Tab' : `Tab ${digit}`, `Cmd+${digit}`, `select-tab-${digit}`), id: `select-tab-${digit}` })),
      { type: 'separator' }, { role: 'front' },
    ] },
    { role: 'help', submenu: [action('Keyboard Shortcuts', 'CmdOrCtrl+/', 'shortcuts')] },
  ]));
}

void app.whenReady().then(() => {
  // The packaged app uses its bundle icon, which follows the system's icon appearance.
  if (!app.isPackaged) app.dock?.setIcon(join(__dirname, '../../assets/icon.png'));
  preferences = new PreferencesStore(app.getPath('userData'));
  const keys = new KeyStore(app.getPath('userData'), {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: text => safeStorage.encryptStringAsync(text),
    decrypt: async data => (await safeStorage.decryptStringAsync(data)).result,
  });
  const integrationDirectory = app.isPackaged ? join(process.resourcesPath, 'shell-integration') : join(app.getAppPath(), 'src/shell-integration');
  manager = new SessionManager((size, cwd, nonce) => {
    const launch = buildShellLaunch({ ...preferences.get(), ...(usableDirectory(cwd) ? { cwd } : {}) }, size, process.env, { directory: integrationDirectory, nonce }, keys.environment());
    return spawn(launch.file, launch.args, launch.options);
  }, (owner, event) => {
    const contents = webContents.fromId(owner);
    if (contents && !contents.isDestroyed()) contents.send('terminal:event', event);
  }, terminatePty, shellCurrentDirectory);
  updates = new UpdateManager({
    version: app.getVersion(),
    enabled: app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64' && !process.env.Y_TERM_TEST_DATA,
    native: autoUpdater,
    openFeed: (release, report) => openUpdateFeed(release, report, (url, options) => net.fetch(url, options)),
    fetchRelease: () => fetchLatestRelease((url, options) => net.fetch(url, options)),
    confirm: async () => {
      const options = {
        type: 'warning' as const, buttons: ['Update and Restart', 'Cancel'], defaultId: 0, cancelId: 1,
        title: 'Update Y-Term?', message: 'Download the update and restart Y-Term?',
        detail: 'Y-Term will restart and stop all running processes. Your startup settings determine which Spaces and agent conversations reopen. Save your work before continuing.',
      };
      const window = BrowserWindow.getFocusedWindow();
      const result = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
      return result.response === 0;
    },
    publish: state => {
      const windows = BrowserWindow.getAllWindows();
      const progress = state.progress;
      windows[0]?.setProgressBar(state.status === 'downloading'
        ? (progress?.total ? progress.received / progress.total : 2) : -1);
      for (const window of windows) window.webContents.send('updates:state', state);
    },
    beforeRestart: version => {
      const windows = preferences.get().restoreSpaces ? capture(true) : [];
      if (windows.length) writeSnapshot(app.getPath('userData'), { version, windows });
    },
    restartFailed: () => discardSnapshot(app.getPath('userData')),
  });
  registerTerminalIpc(manager, preferences, documentUrl, updates, attention, notifyAttention, git, vscode, restores, layoutChanged, () => persist(), keys);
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
  const directory = app.getPath('userData');
  const update = takeSnapshot(directory, app.getVersion());
  const snapshot = preferences.get().restoreSpaces ? update ?? loadWorkspace(directory) : undefined;
  if (snapshot?.windows.length) for (const window of snapshot.windows) createWindow(window);
  else createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(lastClosed); });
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
  quitting = true;
  if (preferences && manager) persist(true);
  for (const window of BrowserWindow.getAllWindows()) manager?.closeOwner(window.webContents.id);
});
