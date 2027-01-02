import type { LiveWorkspace, Workspace } from './spaces.ts';
import type { AgentResume } from './agent-resume.ts';
import type { UpdateState } from './update-protocol.ts';

export interface Disposable { dispose(): void }
export interface PtyProcess {
  pid: number;
  onData(listener: (data: string) => void): Disposable;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): Disposable;
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal?: string): void;
}

export interface Dimensions { cols: number; rows: number }
export interface AgentProcess { name: string; pid: number }
export type TerminalEvent =
  | { type: 'data'; id: string; sequence: number; data: string }
  | { type: 'integration'; id: string; nonce: string }
  | { type: 'directory'; id: string; cwd: string }
  | { type: 'ssh'; id: string; destination?: string }
  | { type: 'agent'; id: string; agent?: string; agentPid?: number }
  | { type: 'exit'; id: string; exitCode: number; signal?: number; error?: string };
/** A repository's root and local branch names, as Git reports them. */
/** `linked` lists the branches checked out in linked worktrees, which delete removes along with the branch. */
export interface BranchList { root: string; names: string[]; linked: string[] }
export interface WindowBounds { x: number; y: number; width: number; height: number }
export interface Preferences {
  fontFamily: string;
  fontSize: number;
  theme: 'dark' | 'light' | 'system';
  scrollback: number;
  shell: string;
  shellIntegration: boolean;
  restoreSpaces?: boolean;
  resumeAgents?: boolean;
  cwd: string;
  agentPanel?: { height: number; collapsed: boolean; priority: boolean };
  sidebarWidth?: number;
  bounds?: WindowBounds;
}
/** Names of the stored keys. Values stay in the main process; `error` is set while they cannot be unlocked. */
export interface KeyList { names: string[]; error?: string }
export interface RestoredTab { name?: string; cwd?: string; resume?: AgentResume }
/** Tabs for one window after an update restart, in sidebar order. */
export interface RestoredTabs { tabs: RestoredTab[]; active: number }
export type MenuAction = 'new-space' | 'next-space' | 'previous-space' | `select-space-${number}` | 'new-tab' | 'close-tab' | 'find' | 'settings' | 'keys' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'clear' | 'next-tab' | 'previous-tab' | 'toggle-sidebar' | 'next-agent' | 'previous-agent' | 'shortcuts'
  | 'select-tab-1' | 'select-tab-2' | 'select-tab-3' | 'select-tab-4' | 'select-tab-5' | 'select-tab-6' | 'select-tab-7' | 'select-tab-8' | 'select-tab-9';
export interface TerminalAPI {
  getWindowActivity(): Promise<boolean>;
  onWindowActivity(listener: (active: boolean) => void): () => void;
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  installUpdate(): Promise<void>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  getPathForFile(file: File): string;
  /** Starts in `sourceId`'s live directory, otherwise in `cwd` when it is usable. */
  create(size: Dimensions, sourceId?: string, cwd?: string): Promise<string>;
  ready(id: string): void;
  write(id: string, data: string, binary?: boolean): void;
  resize(id: string, cols: number, rows: number): void;
  acknowledge(id: string, sequence: number): void;
  close(id: string): Promise<void>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
  onAction(listener: (action: MenuAction) => void): () => void;
  getPreferences(): Promise<Preferences>;
  savePreferences(value: Partial<Preferences>): Promise<Preferences>;
  listKeys(): Promise<KeyList>;
  addKey(name: string, value: string): Promise<KeyList>;
  replaceKey(name: string, value: string): Promise<KeyList>;
  /** Asks for confirmation first; the list is unchanged if the user cancels. */
  deleteKey(name: string): Promise<KeyList>;
  /** Copies the value from the main process, so it never reaches the page. */
  copyKey(name: string): Promise<void>;
  retryKeys(): Promise<KeyList>;
  /** Asks for confirmation, then discards stored keys that cannot be unlocked. */
  resetKeys(): Promise<KeyList>;
  openLink(url: string): Promise<void>;
  /** Opens a file in its default app. */
  openFile(id: string, path: string): Promise<void>;
  /** Opens a VS Code diff of a file with Git changes against its staged or committed version. */
  diffFile(id: string, path: string): Promise<void>;
  /** Local branches of the repository that contains the tab's current directory. */
  listBranches(id: string): Promise<BranchList | undefined>;
  copyText(text: string): Promise<void>;
  copyBranch(name: string): Promise<void>;
  /** Asks for confirmation, then deletes the branch and any linked worktree it is checked out in; resolves false if the user cancels. */
  deleteBranch(root: string, name: string): Promise<boolean>;
  /** Asks before closing a tab whose agent is still working; resolves true to close. */
  confirmCloseTab(agent?: string): Promise<boolean>;
  setAttentionCount(count: number): void;
  notifyAttention(tab: string, title: string, body: string): void;
  onAttentionActivate(listener: (tab: string) => void): () => void;
  setLayout(layout: LiveWorkspace): void;
  takeRestoredTabs(): Promise<Workspace | undefined>;
  canResume(cwd: string): Promise<boolean>;
  onStartupChange(listener: (restore: boolean, resume: boolean) => void): () => void;
}

declare global { interface Window { terminal: TerminalAPI } }

export function resolveTheme(theme: Preferences['theme'], systemDark: boolean): 'dark' | 'light' {
  if (theme === 'system') return systemDark ? 'dark' : 'light';
  return theme;
}
