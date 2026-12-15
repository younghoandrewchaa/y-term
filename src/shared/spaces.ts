import type { RestoredTab, RestoredTabs } from './terminal-protocol.ts';

export const MAX_TABS = 32;
export const icons = {
  Grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  Folder: 'M3 5h7l2 3h9v12H3z',
  Diamond: 'M12 2L22 12 12 22 2 12Z',
  Terminal: 'm5 7 5 5-5 5M13 17h6',
  Circle: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
};
export const colours = { Blue: 'accent', Purple: 'agent', Green: 'green', Amber: 'attention', Red: 'danger' };
export interface SpaceInfo { name: string; icon: keyof typeof icons; colour: keyof typeof colours }
export interface SavedSpace extends SpaceInfo, RestoredTabs {}
export interface Workspace { spaces: SavedSpace[]; selected: number }
export function defaultSpace(name = 'Default'): SavedSpace {
  return { name, icon: 'Grid', colour: 'Blue', tabs: [], active: 0 };
}
export function migrate(layout: RestoredTabs | Workspace): Workspace {
  return 'spaces' in layout ? layout : { spaces: [{ ...defaultSpace(), tabs: layout.tabs, active: layout.active }], selected: 0 };
}
export function highestStatus(labels: (string | undefined)[]) {
  return ['Waiting', 'Error', 'Done', 'Working'].find(label => labels.includes(label));
}
export function successor<T>(tabs: T[], history: T[], removedIndex: number): T | undefined {
  return history.find(tab => tabs.includes(tab)) ?? tabs[Math.min(removedIndex, tabs.length - 1)];
}
export type LiveWorkspace = Workspace & { sessionIds?: (string | undefined)[] };
