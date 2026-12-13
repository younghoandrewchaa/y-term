import { colours, icons, MAX_TABS } from '../shared/spaces.ts';
import type { Workspace, SavedSpace } from '../shared/spaces.ts';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { validateAgentResume } from '../shared/agent-resume.ts';
import type { RestoredTab, RestoredTabs, WindowBounds } from '../shared/terminal-protocol.ts';
import { validateBounds } from './preferences.ts';

export type RestoreWindow = (RestoredTabs | Workspace) & { bounds: WindowBounds };
/** Tabs to reopen after an update restart, valid only for the version being installed. */
export interface RestoreSnapshot { version: string; windows: RestoreWindow[] }

const FILE = 'restore-after-update.json';
const MAX_WINDOWS = 16;
const WORKSPACE = 'workspace.json';

function validName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\x00-\x1f]/.test(name)) throw new Error('Invalid name.');
  return name;
}

function validIndex(index: number, length: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < Math.max(1, length);
}

export function validateWorkspace(value: unknown): Workspace {
  const { spaces, selected } = value as Workspace;
  if (!Array.isArray(spaces) || !spaces.length || !validIndex(selected, spaces.length)) throw new Error('Invalid Spaces.');
  let count = 0;
  return { selected, spaces: spaces.map(({ name, icon, colour, tabs, active }: SavedSpace) => {
    if (typeof icon !== 'string' || !Object.hasOwn(icons, icon) || typeof colour !== 'string' || !Object.hasOwn(colours, colour)) throw new Error('Invalid Space appearance.');
    if (!Array.isArray(tabs) || (count += tabs.length) > MAX_TABS || !validIndex(active, tabs.length)) throw new Error('Invalid Space tabs.');
    return { name: validName(name), icon, colour, active, tabs: tabs.map(validateTab) };
  }) };
}

function validateTab(value: unknown): RestoredTab {
  if (!value || typeof value !== 'object') throw new Error('Invalid restored tab.');
  const { cwd, resume, name } = value as Record<string, unknown>;
  if (cwd !== undefined && (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > 4096 || /[\x00-\x1f]/.test(cwd))) throw new Error('Invalid restored directory.');
  return { ...(name !== undefined ? { name: validName(name) } : {}), ...(cwd !== undefined ? { cwd } : {}), ...(resume !== undefined ? { resume: validateAgentResume(resume) } : {}) };
}

export function validateSnapshot(value: unknown): RestoreSnapshot {
  if (!value || typeof value !== 'object') throw new Error('Invalid restore snapshot.');
  const { version, windows } = value as Record<string, unknown>;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid restore version.');
  if (!Array.isArray(windows) || windows.length > MAX_WINDOWS) throw new Error('Invalid restored windows.');
  return { version, windows: windows.map(window => {
    if (!window || typeof window !== 'object') throw new Error('Invalid restored window.');
    const { bounds, tabs, active } = window as Record<string, unknown>;
    if ('spaces' in window) return { bounds: validateBounds(bounds), ...validateWorkspace(window) };
    if (!Array.isArray(tabs) || !tabs.length || tabs.length > MAX_TABS) throw new Error('Invalid restored tabs.');
    if (typeof active !== 'number' || !Number.isInteger(active) || active < 0 || active >= tabs.length) throw new Error('Invalid active tab.');
    return { bounds: validateBounds(bounds), tabs: tabs.map(validateTab), active };
  }) };
}

export function writeSnapshot(directory: string, snapshot: RestoreSnapshot, file = FILE): void {
  const valid = validateSnapshot(snapshot);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, file);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(valid), { mode: 0o600 });
  renameSync(temporary, path);
}

export function discardSnapshot(directory: string): void {
  rmSync(join(directory, FILE), { force: true });
}

/** Reads the snapshot at most once; a failed update relaunches the old version, which ignores it. */
export function takeSnapshot(directory: string, currentVersion: string): RestoreSnapshot | undefined {
  let snapshot: RestoreSnapshot | undefined;
  try { snapshot = validateSnapshot(JSON.parse(readFileSync(join(directory, FILE), 'utf8'))); }
  catch { /* Missing or unreadable snapshots start a normal session. */ }
  try { discardSnapshot(directory); }
  catch (error) { console.error('Could not remove restore snapshot:', error); }
  return snapshot?.version === currentVersion ? snapshot : undefined;
}

export function saveWorkspace(directory: string, snapshot?: RestoreSnapshot): void {
  if (snapshot) writeSnapshot(directory, snapshot, WORKSPACE);
  else rmSync(join(directory, WORKSPACE), { force: true });
}

export function loadWorkspace(directory: string): RestoreSnapshot | undefined {
  try { return validateSnapshot(JSON.parse(readFileSync(join(directory, WORKSPACE), 'utf8'))); }
  catch { return undefined; }
}
