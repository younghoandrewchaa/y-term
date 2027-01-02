import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { MenuAction, TerminalAPI, TerminalEvent } from '../shared/terminal-protocol.ts';
import type { UpdateState } from '../shared/update-protocol.ts';

const api: TerminalAPI = {
  getWindowActivity: () => ipcRenderer.invoke('window:activity'),
  onWindowActivity: listener => {
    const receive = (_event: IpcRendererEvent, active: boolean) => listener(active);
    ipcRenderer.on('window:activity', receive);
    return () => { ipcRenderer.removeListener('window:activity', receive); };
  },
  getUpdateState: () => ipcRenderer.invoke('updates:get'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  installUpdate: () => ipcRenderer.invoke('updates:install'),
  onUpdateState: listener => {
    const receive = (_event: IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on('updates:state', receive);
    return () => { ipcRenderer.removeListener('updates:state', receive); };
  },
  getPathForFile: file => webUtils.getPathForFile(file),
  create: (size, sourceId, cwd) => ipcRenderer.invoke('terminal:create', size, sourceId, cwd),
  ready: id => ipcRenderer.send('terminal:ready', id),
  write: (id, data, binary = false) => ipcRenderer.send('terminal:write', id, data, binary),
  resize: (id, cols, rows) => ipcRenderer.send('terminal:resize', id, cols, rows),
  acknowledge: (id, sequence) => ipcRenderer.send('terminal:ack', id, sequence),
  close: id => ipcRenderer.invoke('terminal:close', id),
  onEvent: listener => {
    const receive = (_event: IpcRendererEvent, value: TerminalEvent) => listener(value);
    ipcRenderer.on('terminal:event', receive);
    return () => { ipcRenderer.removeListener('terminal:event', receive); };
  },
  onAction: listener => {
    const receive = (_event: IpcRendererEvent, value: MenuAction) => listener(value);
    ipcRenderer.on('terminal:action', receive);
    return () => { ipcRenderer.removeListener('terminal:action', receive); };
  },
  getPreferences: () => ipcRenderer.invoke('preferences:get'),
  savePreferences: value => ipcRenderer.invoke('preferences:save', value),
  listKeys: () => ipcRenderer.invoke('keys:list'),
  addKey: (name, value) => ipcRenderer.invoke('keys:add', name, value),
  replaceKey: (name, value) => ipcRenderer.invoke('keys:replace', name, value),
  deleteKey: name => ipcRenderer.invoke('keys:delete', name),
  copyKey: name => ipcRenderer.invoke('keys:copy', name),
  retryKeys: () => ipcRenderer.invoke('keys:retry'),
  resetKeys: () => ipcRenderer.invoke('keys:reset'),
  openLink: url => ipcRenderer.invoke('terminal:open-link', url),
  openFile: (id, path) => ipcRenderer.invoke('terminal:open-file', id, path),
  diffFile: (id, path) => ipcRenderer.invoke('terminal:diff-file', id, path),
  listBranches: id => ipcRenderer.invoke('terminal:branches', id),
  copyText: text => ipcRenderer.invoke('terminal:copy-text', text),
  copyBranch: name => ipcRenderer.invoke('terminal:copy-branch', name),
  deleteBranch: (root, name) => ipcRenderer.invoke('terminal:delete-branch', root, name),
  confirmCloseTab: agent => ipcRenderer.invoke('terminal:confirm-close', agent),
  setAttentionCount: count => ipcRenderer.send('attention:count', count),
  notifyAttention: (tab, title, body) => ipcRenderer.send('attention:notify', tab, title, body),
  onAttentionActivate: listener => {
    const receive = (_event: IpcRendererEvent, tab: string) => listener(tab);
    ipcRenderer.on('attention:activate', receive);
    return () => { ipcRenderer.removeListener('attention:activate', receive); };
  },
  setLayout: layout => ipcRenderer.send('session:layout', layout),
  canResume: cwd => ipcRenderer.invoke('session:can-resume', cwd),
  onStartupChange: listener => {
    const receive = (_event: IpcRendererEvent, restore: boolean, resume: boolean) => listener(restore, resume);
    ipcRenderer.on('preferences:startup', receive);
    return () => { ipcRenderer.removeListener('preferences:startup', receive); };
  },
  takeRestoredTabs: () => ipcRenderer.invoke('session:take-restore'),
};
contextBridge.exposeInMainWorld('terminal', api);
