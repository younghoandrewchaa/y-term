import { defaultSpace, highestStatus, MAX_TABS, successor, type SavedSpace, type SpaceInfo } from '../shared/spaces.ts';
import { customize, editName, iconFor, popup } from './space-controls.ts';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { HANGUL_FONT, TerminalView } from './terminal-view.ts';
import { attachSidebarResize } from './sidebar-resize.ts';
import type { AttentionSignal } from '../shared/attention.ts';
import { resumeCommand } from '../shared/agent-resume.ts';
import { resolveTheme, type MenuAction, type Preferences, type RestoredTab } from '../shared/terminal-protocol.ts';
import type { UpdateState } from '../shared/update-protocol.ts';
import { agentStatusLabel, closeNeedsConfirmation, reduceAgentStatus } from '../shared/agent-status.ts';
import type { AgentStatusEvent, AgentStatusState } from '../shared/agent-status.ts';
import { attentionQueue, attentionStep, screenState } from '../shared/agents.ts';
import { attachKeysDialog } from './keys-dialog.ts';
import { attachAgentPanel } from './agent-panel.ts';
import { detachOpener, insertAfterOpener, moveTab, shortcutTabIndex, tabShortcutDigit } from '../shared/tab-order.ts';

// A file dropped outside a terminal must not navigate away from the app.
for (const type of ['dragover', 'drop'] as const) {
  document.addEventListener(type, event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
  });
}

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tablist = element('tabs');
const panels = element('panels');
const message = element('message');
const settings = element<HTMLDialogElement>('settings');
const settingsForm = element<HTMLFormElement>('settings-form');
const shortcuts = element<HTMLDialogElement>('shortcuts');
const openKeys = attachKeysDialog(element<HTMLDialogElement>('keys'));
const findBar = element('find-bar');
const findInput = element<HTMLInputElement>('find-input');
interface Tab { space: Space; name?: string; button: HTMLButtonElement; label: HTMLElement; wrapper: HTMLElement; panel: HTMLElement; view: TerminalView; cwd: string; destination?: string; remotePath?: string; shell: string; agent?: string; agentPid?: number; attention: boolean; agentStatus: AgentStatusState; statusLabel: HTMLElement; lastStatusNotification: number; opener?: Tab; number: HTMLElement; attentionAt?: number; explicit?: boolean; sample?: () => void }
interface Space extends SpaceInfo {
  tabs: Tab[];
  history: Tab[];
  pending: RestoredTab[];
  initial: number;
  row: HTMLButtonElement;
}
const spaces: Space[] = [];
let current: Space;
let tabs: Tab[] = [];
let hydrating = false;
let movingSpace: Space | undefined;
const allTabs = () => spaces.flatMap(space => space.tabs);
const countTabs = (space: Space) => space.tabs.length + space.pending.length;
const totalTabs = () => spaces.reduce((n, space) => n + countTabs(space), 0);
const spaceList = element('spaces');

function refreshSpaces(): void {
  refreshAgents();
  element('session-count').textContent = String(spaces.length);
  spaces.forEach((space, index) => {
    const { row } = space;
    row.setAttribute('aria-current', String(current === space));
    const indicator = row.querySelector<HTMLElement>('.space-status')!;
    const status = highestStatus(space.tabs.map(tab => agentStatusLabel(tab.agentStatus))) ?? (space.tabs.some(tab => tab.attention) ? 'Attention' : undefined);
    indicator.dataset.status = status ?? '';
    row.title = [space.name, status].filter(Boolean).join(' · ');
    row.querySelector('.space-count')!.textContent = String(countTabs(space));
    row.querySelector('.space-number')!.textContent = index < 9 ? String(index + 1) : '';
  });
}
function makeSpace(saved: SavedSpace): Space {
  const row = document.createElement('button');
  row.className = 'space';
  row.draggable = true;
  const { name, icon, colour } = saved;
  const space: Space = { name, icon, colour, tabs: [], history: [], pending: saved.tabs, initial: saved.active, row };
  const title = document.createElement('span');
  title.className = 'space-name';
  title.textContent = name;
  const badge = (type: string) => {
    const span = document.createElement('span');
    span.className = 'space-' + type;
    return span;
  };
  row.append(badge('number'), iconFor(space), title, badge('status'), badge('count'));
  row.onclick = () => switchSpace(space);
  row.onkeydown = event => {
    if (event.target !== row) return;
    const index = spaces.indexOf(space);
    const target = ({ ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: spaces.length - 1 } as Record<string, number>)[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (spaces[target]) { switchSpace(spaces[target]); spaces[target].row.focus(); }
  };
  const rename = () => editName(title, space.name, value => {
    title.textContent = space.name = value || space.name;
    publishLayout();
    updateHeader();
  });
  row.ondblclick = rename;
  row.oncontextmenu = event => popup(event, [
    ['New Tab', () => { switchSpace(space); void newTab(); }],
    ['Rename', rename],
    ['Change Icon and Colour…', () => customize(space, () => { row.querySelector('svg')!.replaceWith(iconFor(space)); publishLayout(); })],
    ['Delete Space…', () => deleteSpace(space), spaces.length === 1],
  ]);
  row.ondragstart = event => {
    movingSpace = space;
    event.dataTransfer!.setData('application/x-y-term-space', name);
    event.dataTransfer!.effectAllowed = 'move';
  };
  row.ondragend = () => { movingSpace = undefined; delete row.dataset.drop; };
  row.ondragover = event => {
    if (!movingSpace && !isTabDrag(event)) return;
    event.preventDefault();
    row.dataset.drop = movingSpace ? (event.offsetY < row.offsetHeight / 2 ? 'before' : 'after') : 'inside';
  };
  row.ondragleave = () => { delete row.dataset.drop; };
  row.ondrop = event => {
    event.preventDefault();
    const after = row.dataset.drop === 'after';
    delete row.dataset.drop;
    if (dragged) { const tab = dragged; dragged = undefined; delete tab.wrapper.dataset.dragging; moveTo(tab, space); }
    else if (movingSpace && movingSpace !== space) {
      spaces.splice(spaces.indexOf(movingSpace), 1);
      spaces.splice(spaces.indexOf(space) + Number(after), 0, movingSpace);
      spaceList.insertBefore(movingSpace.row, after ? row.nextSibling : row);
      movingSpace = undefined;
      publishLayout();
    }
  };
  spaces.push(space);
  spaceList.append(row);
  return space;
}
function createSpace(moving?: Tab): void {
  if (!moving && totalTabs() >= MAX_TABS) { report('Maximum 32 tabs per window.'); return; }
  element('sidebar').hidden = false;
  let n = 1;
  while (spaces.some(s => s.name === 'Space ' + n)) n++;
  const placeholder = document.createElement('span');
  spaceList.append(placeholder);
  editName(placeholder, 'Space ' + n, name => {
    placeholder.remove();
    const space = makeSpace(defaultSpace(name || 'Space ' + n));
    if (moving) moveTo(moving, space);
    else { switchSpace(space); void newTab(); }
    space.row.scrollIntoView({ block: 'nearest' });
  }, () => { placeholder.remove(); active?.view.focus(); });
}
function switchSpace(space: Space): void {
  current = space;
  tabs = space.tabs;

  if (space.pending.length) {
    // Tabs moved here before the first visit already have running shells. Append
    // them after the saved tabs without starting their sessions a second time.
    hydrating = true;
    const moved = tabs.splice(0);
    const pending = space.pending.splice(0);
    for (const saved of pending) void newTab(saved);
    tabs.push(...moved);
    if (!space.history.length && tabs[space.initial]) space.history.push(tabs[space.initial]);
    hydrating = false;
  }
  tablist.replaceChildren(...tabs.map(tab => tab.wrapper));
  renumberTabs();
  const next = space.history[0] ?? tabs[0];
  if (next) select(next);
  else { show(undefined); element('empty-new-tab').focus(); }
  space.row.scrollIntoView({ block: 'nearest' });
}
function deleteSpace(space: Space): void {
  const count = countTabs(space);
  if (spaces.length <= 1) return;
  if (count && !confirm(`Delete “${space.name}” and close ${count} tab${count === 1 ? '' : 's'}? All running processes in this Space will stop.`)) return;
  const index = spaces.indexOf(space);
  spaces.splice(index, 1);
  space.row.remove();
  for (const tab of space.tabs) { tab.panel.remove(); void tab.view.close().catch(report); }
  if (current === space || (active && space.tabs.includes(active))) switchSpace(current === space ? spaces[Math.min(index, spaces.length - 1)] : current);
  else { publishLayout(); }
  publishAttention();
  refreshSpaces();
}
function removeFromSpace(tab: Tab): void {
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  tab.wrapper.remove();
  detachOpener(tabs, tab);
  current.history = current.history.filter(item => item !== tab);
  const next = successor(tabs, current.history, index);
  if (next && !current.history.length) current.history.push(next);
}
function moveTo(tab: Tab, space: Space): void {
  if (space === current || !tabs.includes(tab)) return;
  removeFromSpace(tab);
  tab.space = space;
  space.tabs.push(tab);
  if (!space.history.length && !space.pending.length) space.history.push(tab);
  switchSpace(current);
}
element('new-space').onclick = () => createSpace();
element('new-space').ondragover = event => { if (isTabDrag(event)) event.preventDefault(); };
element('new-space').ondrop = event => { if (dragged) { event.preventDefault(); createSpace(dragged); } };

let active: Tab | undefined;
let preferences: Preferences;
let counter = 0;
let renderPanel: ReturnType<typeof attachAgentPanel> | undefined;
let attentionSequence = 0;
let windowActive = false;
let activityReceived = false;
window.terminal.onWindowActivity(value => {
  activityReceived = true;
  windowActive = value;
  if (!value) showTabNumbers(false);
  if (active && isViewed(active)) clearAttention(active);
});
void window.terminal.getWindowActivity().then(value => {
  if (activityReceived) return;
  windowActive = value;
  if (active && isViewed(active)) clearAttention(active);
}).catch(report);

let updateState: UpdateState | undefined;
let upToDate = false;
let upToDateTimer: ReturnType<typeof setTimeout> | undefined;
function renderUpdate(state: UpdateState): void {
  updateState = state;
  element('app-updates').dataset.status = state.status;
  element('app-version').textContent = `v${state.version}`;
  const status = element('update-status');
  const button = element<HTMLButtonElement>('update-button');
  const busy = ['confirming', 'downloading', 'preparing', 'installing'].includes(state.status);
  const labels: Partial<Record<UpdateState['status'], string>> = {
    checking: 'Checking for updates…', available: `Version ${state.latestVersion} available`,
    confirming: 'Waiting for confirmation…', downloading: 'Downloading update…', preparing: 'Preparing update…', installing: 'Installing and restarting…',
    error: state.message || 'Update failed. Try again.',
  };
  const label = labels[state.status] || '';
  if (status.textContent !== label) status.textContent = label;
  const details = element('update-details');
  const bar = element<HTMLProgressElement>('update-progress');
  const percent = element('update-percent');
  const { received = 0, total } = state.progress ?? {};
  details.hidden = state.status !== 'downloading' && state.status !== 'preparing';
  percent.hidden = details.hidden || !total;
  if (total) {
    bar.value = received / total;
    percent.textContent = `${Math.floor(100 * received / total)}%`;
  } else {
    bar.removeAttribute('value');
  }
  const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
  element('update-size').textContent = total ? `${mb(received)} / ${mb(total)}` : mb(received);
  // Only a manual check confirms "up to date"; any later state change clears it.
  if (state.status !== 'idle') {
    upToDate = false;
    clearTimeout(upToDateTimer);
  }
  else if (upToDate) status.textContent = 'Y-Term is up to date';
  status.hidden = !status.textContent;
  button.hidden = !details.hidden || (!busy && state.status !== 'available' && state.status !== 'error');
  button.disabled = busy;
  const check = element<HTMLButtonElement>('update-check');
  check.hidden = state.status === 'disabled';
  check.disabled = busy || state.status === 'checking';
  button.textContent = state.status === 'error' ? (state.latestVersion ? 'Retry update' : 'Retry check') :
    busy ? (state.status === 'confirming' ? 'Update' : 'Updating…') : 'Update';
}
window.terminal.onUpdateState(renderUpdate);
// Subscribe first, then ignore an initial snapshot if a newer event arrived.
void window.terminal.getUpdateState().then(state => { if (!updateState) renderUpdate(state); }).catch(report);
element<HTMLButtonElement>('update-check').onclick = () => {
  if (!updateState) return;
  element<HTMLButtonElement>('update-check').disabled = true;
  // Use the returned state: the reply may arrive before or after the state events.
  void window.terminal.checkForUpdates().then(state => {
    clearTimeout(upToDateTimer);
    upToDate = state.status === 'idle';
    renderUpdate(state);
    if (upToDate) {
      upToDateTimer = setTimeout(() => {
        upToDate = false;
        if (updateState) renderUpdate(updateState);
      }, 5000);
    }
  }, () => {
    if (updateState) renderUpdate({ ...updateState, status: 'error', message: 'Could not check for updates.' });
  });
};
element<HTMLButtonElement>('update-button').onclick = () => {
  if (!updateState) return;
  element<HTMLButtonElement>('update-button').disabled = true;
  const request = updateState.latestVersion ? window.terminal.installUpdate() : window.terminal.checkForUpdates();
  void request.catch(() => {
    if (updateState) renderUpdate({ ...updateState, status: 'error', message: 'Update request failed. Try again.' });
  });
};

function report(value: unknown): void { message.textContent = String(value); }
function directoryName(cwd: string): string { return cwd.split('/').filter(Boolean).pop() || '/'; }
// ⌘1–⌘9 shortcuts: label each tab with its digit, shown while ⌘ is held.
function renumberTabs(): void {
  tabs.forEach((tab, index) => {
    const digit = tabShortcutDigit(index, tabs.length);
    tab.number.textContent = digit === undefined ? '' : String(digit);
    if (digit === undefined) tab.button.removeAttribute('aria-keyshortcuts');
    else tab.button.setAttribute('aria-keyshortcuts', `Meta+${digit}`);
  });
}
let tabNumbersTimer: ReturnType<typeof setTimeout> | undefined;
function showTabNumbers(show: boolean): void {
  delete element('sidebar').dataset.showSpaceNumbers;
  clearTimeout(tabNumbersTimer);
  tabNumbersTimer = undefined;
  if (show) element('sidebar').dataset.showTabNumbers = '';
  else delete element('sidebar').dataset.showTabNumbers;
}
// Capture phase: xterm handles keys on its textarea and must not hide them from this.
window.addEventListener('keydown', event => {
  if (event.metaKey && event.altKey && ['Meta','Alt'].includes(event.key)) {
    showTabNumbers(false);
    element('sidebar').dataset.showSpaceNumbers = '';
  } else if (event.key === 'Meta' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
    if (!event.repeat && tabNumbersTimer === undefined) tabNumbersTimer = setTimeout(() => showTabNumbers(true), 300);
  } else showTabNumbers(false);
}, true);
window.addEventListener('keyup', event => { if (event.key === 'Meta' || event.key === 'Alt') showTabNumbers(false); }, true);
window.addEventListener('blur', () => showTabNumbers(false));
function agentIcon(agent: string): SVGSVGElement {
  const icon = element<HTMLTemplateElement>('agent-icon').content.querySelector('svg')!.cloneNode(true) as SVGSVGElement;
  const mark = document.getElementById(`mark-${agent}`);
  if (mark) {
    const use = document.createElementNS(icon.namespaceURI, 'use');
    use.setAttribute('href', `#${mark.id}`);
    icon.replaceChildren(use);
    icon.classList.add('agent-mark');
  }
  const title = document.createElementNS(icon.namespaceURI, 'title');
  title.textContent = agent === 'Claude' ? 'Claude Code' : agent;
  icon.prepend(title);
  icon.setAttribute('aria-label', `${title.textContent} running`);
  return icon;
}

function updateHeader(): void {
  element('active-directory').textContent = (active?.destination ? active.remotePath : active?.cwd) || '';
  const destination = active?.destination;
  const ssh = element('ssh-destination');
  ssh.hidden = !destination;
  ssh.textContent = destination && destination !== 'SSH' ? `SSH · ${destination}` : destination ?? '';
  ssh.title = ssh.textContent;
  const connection = element('active-shell');
  connection.parentElement!.hidden = !active;
  connection.textContent = active?.destination ? 'SSH' : active ? `${active.agent ?? active.shell} · Local` : 'Local';
  if (active?.agent && !active.destination) connection.prepend(agentIcon(active.agent));
  refreshSpaces();
  element('empty-state').hidden = tabs.length > 0;
}
function jumpAgent(direction: 1 | -1, waitingOnly = false): void {
  const candidates = allTabs().filter(tab => !waitingOnly || agentStatusLabel(tab.agentStatus) === 'Waiting');
  const queue = attentionQueue(candidates, tab => tab.attentionAt);
  const target = attentionStep(queue, active, direction);
  if (target) select(target);
}

const agentNames = new Map(Array.from(document.querySelectorAll('[id^="mark-"]'), mark => {
  const name = mark.id.slice(5);
  return [name.toLowerCase(), name] as const;
}));
agentNames.set('claude-code', 'Claude');
agentNames.set('gemini-cli', 'Gemini');

function refreshAgents(): void {
  renderPanel?.(allTabs().flatMap(tab => {
    const report = tab.agentStatus.reported;
    const app = report?.app;
    const agent = tab.agent ?? (app ? agentNames.get(app.toLowerCase()) ?? app : report && !tab.destination ? 'Agent' : undefined);
    return agent ? [{ id: tab.button.id, agent, detail: tab.space.name + ' · ' + tab.label.textContent,
      status: agentStatusLabel(tab.agentStatus), selected: tab === active, select: () => select(tab) }] : [];
  }));
}

// Sample only after writes, using the live buffer even when scrolled back.
function watchAgent(tab: Tab): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const terminal = tab.view.terminal;
  const schedule = () => {
    if (timer || !tab.agent || tab.explicit || tab.destination) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!allTabs().includes(tab) || !tab.agent || tab.explicit || tab.destination) return;
      const buffer = terminal.buffer.active;
      const lines: string[] = [];
      for (let y = terminal.rows - 1; y >= 0 && lines.length < 12; y--) {
        const line = buffer.getLine(buffer.baseY + y)?.translateToString(true);
        if (line?.trim()) lines.unshift(line);
      }
      const state = screenState(tab.agent, lines);
      if (state !== tab.agentStatus.reported?.state) {
        updateAgentStatus(tab, state ? { type: 'report', report: { state, id: '' }, viewed: isViewed(tab) } : { type: 'reset' });
      }
    }, 200);
  };
  tab.sample = schedule;
  terminal.onWriteParsed(schedule);
}
function isViewed(tab: Tab): boolean {
  return active === tab && windowActive && document.visibilityState === 'visible' && !document.querySelector('dialog[open]');
}
function hasAttention(tab: Tab): boolean {
  const label = agentStatusLabel(tab.agentStatus);
  return tab.attention || label === 'Waiting' || label === 'Error' || label === 'Done';
}
function publishAttention(): void { window.terminal.setAttentionCount(allTabs().filter(hasAttention).length); }
function renderTabStatus(tab: Tab): void {
  const label = agentStatusLabel(tab.agentStatus);
  tab.statusLabel.textContent = label ?? '';
  tab.statusLabel.title = label ?? '';
  tab.button.title = [tab.label.textContent, tab.remotePath || tab.cwd, label].filter(Boolean).join(' · ');
  tab.statusLabel.hidden = !label;
  if (label) tab.wrapper.dataset.agentStatus = label.toLowerCase();
  else delete tab.wrapper.dataset.agentStatus;
  if (hasAttention(tab)) tab.wrapper.dataset.attention = 'true';
  else delete tab.wrapper.dataset.attention;
  const description = [label ? `Agent status: ${label}` : '', tab.attention ? 'Needs attention' : ''].filter(Boolean).join('. ');
  if (description) tab.button.setAttribute('aria-description', description);
  else tab.button.removeAttribute('aria-description');
  publishAttention();
  refreshSpaces();
}
function updateAgentStatus(tab: Tab, event: AgentStatusEvent): void {
  if (!allTabs().includes(tab)) return;
  const before = agentStatusLabel(tab.agentStatus);
  tab.agentStatus = reduceAgentStatus(tab.agentStatus, event);
  const label = agentStatusLabel(tab.agentStatus);
  renderTabStatus(tab);
  if (label !== before) {
    tab.attentionAt = label === 'Waiting' || label === 'Error' ? tab.attentionAt ?? ++attentionSequence : undefined;
  }
  if (label !== before && (label === 'Waiting' || label === 'Error' || label === 'Done') && !isViewed(tab)) {
    // A program can report at output speed; keep desktop notifications bounded.
    const now = Date.now();
    if (now - tab.lastStatusNotification < 1000) return;
    tab.lastStatusNotification = now;
    window.terminal.notifyAttention(tab.button.id, tab.label.textContent || 'Y-Term',
      label === 'Error' ? 'Agent error' : label === 'Waiting' ? `Waiting for you in ${directoryName(tab.cwd)}` : `Finished in ${directoryName(tab.cwd)}`);
  }
}
function publishLayout(): void {
  if (hydrating || !current) return;
  refreshSpaces();
  const sessionIds: (string | undefined)[] = [];
  const saved = spaces.map(space => {
    const { name, icon, colour } = space;
    const tabs = [...space.pending];
    for (const _ of space.pending) sessionIds.push(undefined);
    for (const tab of space.tabs) {
      sessionIds.push(tab.view.sessionId);
      tabs.push({ name: tab.name, cwd: tab.cwd });
    }
    const active = space.pending.length ? space.initial : Math.max(0, space.tabs.indexOf(space.history[0]));
    return { name, icon, colour, tabs, active };
  });
  window.terminal.setLayout({ spaces: saved, selected: spaces.indexOf(current), sessionIds });
}
function needsAttention(tab: Tab, signal: AttentionSignal): void {
  // The user is already looking at it; repeated signals collapse until it is seen.
  if (!allTabs().includes(tab) || isViewed(tab) || hasAttention(tab)) return;
  tab.attention = true;
  renderTabStatus(tab);
  tab.lastStatusNotification = Date.now();
  window.terminal.notifyAttention(tab.button.id, signal.title || tab.label.textContent || 'Y-Term', signal.body || `Needs your attention in ${directoryName(tab.cwd)}`);
}
function clearAttention(tab: Tab): void {
  tab.attention = false;
  if (isViewed(tab)) tab.agentStatus = reduceAgentStatus(tab.agentStatus, { type: 'viewed' });
  renderTabStatus(tab);
}
function select(tab: Tab): void {
  if (tab.space !== current) {
    tab.space.history = [tab, ...tab.space.history.filter(t => t !== tab)];
    switchSpace(tab.space);
    return;
  }
  current.history = [tab, ...current.history.filter(t => t !== tab)];

  show(tab);
}

function show(tab: Tab | undefined): void {
  active = tab;
  if (tab) clearAttention(tab);
  for (const item of allTabs()) {
    const selected = item === tab;
    item.button.setAttribute('aria-selected', String(selected));
    item.panel.hidden = item !== tab;
  }
  for (const item of tabs) item.button.tabIndex = item === tab ? 0 : -1;
  updateHeader();
  publishLayout();
  if (!tab) return;
  tab.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  tab.view.focus();
}
async function newTab(restore?: RestoredTab): Promise<Tab | undefined> {
  if (!current) return;
  if (!restore && totalTabs() >= MAX_TABS) { report('Close a tab before opening another (maximum 32 tabs).'); return; }
  // A restored tab starts in its saved directory instead of the active tab's.
  const source = restore ? undefined : current.history[0];
  const sourceId = source?.view.sessionId;
  const n = ++counter;
  const wrapper = document.createElement('div'); wrapper.className = 'tab'; wrapper.setAttribute('role', 'presentation');
  const button = document.createElement('button'); button.setAttribute('role', 'tab'); button.id = `tab-${n}`;
  const label = document.createElement('span'); label.className = 'tab-label'; label.textContent = `Shell ${n}`;
  const directory = document.createElement('span'); directory.className = 'tab-directory';
  const statusLabel = document.createElement('span'); statusLabel.className = 'tab-agent-status'; statusLabel.hidden = true;
  const meta = document.createElement('span'); meta.className = 'tab-meta'; meta.append(directory, statusLabel);
  const initialCwd = restore ? restore.cwd ?? preferences.cwd : source?.cwd || preferences.cwd;
  directory.textContent = directoryName(initialCwd);
  const text = document.createElement('span'); text.className = 'tab-text'; text.append(label, meta);
  const number = document.createElement('span'); number.className = 'tab-number'; number.setAttribute('aria-hidden', 'true');
  button.append(number, element<HTMLTemplateElement>('session-icon').content.cloneNode(true), text);
  const close = document.createElement('button'); close.className = 'tab-close'; close.textContent = '×'; close.setAttribute('aria-label', 'Close tab');
  const indicator = document.createElement('span'); indicator.className = 'tab-attention'; indicator.setAttribute('aria-hidden', 'true');
  const panel = document.createElement('section'); panel.className = 'terminal-panel'; panel.id = `panel-${n}`;
  panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', button.id); button.setAttribute('aria-controls', panel.id);
  const status = document.createElement('div'); status.className = 'session-status'; status.hidden = true; status.setAttribute('role', 'status');
  const restart = document.createElement('button'); restart.textContent = 'New shell'; restart.onclick = () => { void newTab(); };
  const statusText = document.createElement('span'); status.append(statusText, restart);
  const host = document.createElement('div'); host.className = 'terminal-host'; panel.append(status, host);
  wrapper.append(button, indicator, close); panels.append(panel);
  // The local shell's title, kept through SSH so it returns when SSH ends.
  let shellTitle = '';
  const view = new TerminalView(host, displayPreferences(), title => {
    if (tab.destination) return;
    shellTitle = title;
    refreshTitle();
    if (active?.button === button) updateHeader();
  }, value => {
    statusText.textContent = value; status.hidden = false;
  }, cwd => {
    tab.cwd = cwd;
    refreshTitle();
    publishLayout();
    if (!tab.destination) directory.textContent = directoryName(cwd);
    if (active === tab) updateHeader();
  }, (agent, agentPid) => {
    if (tab.agent && (tab.agent !== agent || tab.agentPid !== agentPid)) {
      tab.explicit = false;
      updateAgentStatus(tab, { type: 'reset' });
    }
    tab.agent = agent;
    panel.classList.toggle('codex', agent === 'Codex');
    tab.agentPid = agentPid;
    tab.sample?.();
    publishLayout();
    if (!tab.destination) refreshIcon();
    if (agent) wrapper.dataset.agent = agent;
    else delete wrapper.dataset.agent;
    if (active === tab) updateHeader();
  }, signal => needsAttention(tab, signal), report => {
    if (report.id) return;
    tab.explicit = report.state !== 'clear';
    const app = report.app ?? (tab.explicit ? tab.agentStatus.reported?.app : undefined);
    updateAgentStatus(tab, { type: 'report', report: { ...report, app }, viewed: isViewed(tab) });
  }, () => {
    tab.agent = undefined;
    panel.classList.remove('codex');
    tab.explicit = true;
    if (tab.destination) showRemote();
    updateAgentStatus(tab, { type: 'reset' });
  }, showRemote);
  function refreshIcon(): void {
    const template = tab.destination ? 'ssh-icon' : 'session-icon';
    const icon = !tab.destination && tab.agent ? agentIcon(tab.agent) : element<HTMLTemplateElement>(template).content.cloneNode(true);
    button.querySelector('svg')?.replaceWith(icon);
  }
  function refreshTitle(): void {
    label.textContent = tab.name || tab.destination || shellTitle || `Shell ${n}`;
    refreshAgents();
    button.title = [label.textContent, tab.remotePath || tab.cwd, agentStatusLabel(tab.agentStatus)].filter(Boolean).join(' · ');
  }
  function showRemote(destination?: string, path?: string): void {
    if (tab.destination && tab.destination !== destination) {
      tab.explicit = false;
      updateAgentStatus(tab, { type: 'reset' });
    }
    const changed = !!tab.destination !== !!destination;
    tab.destination = destination;
    if (changed) {
      wrapper.toggleAttribute('data-ssh', !!destination);
      refreshIcon();
    }
    tab.remotePath = path;
    refreshTitle();
    directory.textContent = destination ? (path ? directoryName(path) : 'SSH') : directoryName(tab.cwd);

    if (active === tab) updateHeader();
  }
  const tab: Tab = { space: current, name: restore?.name, button, label, wrapper, panel, view, cwd: initialCwd, shell: preferences.shell.split('/').pop() || preferences.shell,
    attention: false, agentStatus: { unseenCompletion: false }, statusLabel, lastStatusNotification: 0, opener: source, number };
  watchAgent(tab);
  refreshTitle();
  const rename = () => editName(label, label.textContent || '', name => {
    tab.name = name || undefined;
    refreshTitle();
    publishLayout();
    if (active === tab) view.focus();
  });
  button.ondblclick = rename;
  wrapper.oncontextmenu = event => popup(event, [
    ['Rename', rename],
    ['Move to Space ›', spaces.map((space, i) => [`${i+1}. ${space.name}`, () => moveTo(tab, space), space === current]), spaces.length === 1],
    ['Close Tab', () => void requestCloseTab(tab)],
  ]);
  const index = insertAfterOpener(tabs, tab, source, item => item.opener);
  if (!hydrating) tablist.insertBefore(wrapper, tablist.children[index] ?? null);
  renumberTabs();
  view.terminal.onData(() => clearAttention(tab));
  button.onclick = () => select(tab);
  close.onclick = () => void requestCloseTab(tab).catch(report);
  attachTabDrag(tab);
  button.onkeydown = event => {
    if (event.target !== button) return;
    if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault(); cycle(event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1, tab); active?.button.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault(); select(tabs[event.key === 'Home' ? 0 : tabs.length - 1]); active?.button.focus();
    }
  };
  if (!hydrating) select(tab);
  else panel.hidden = true;
  try {
    await view.start(sourceId, restore?.cwd ?? (sourceId ? undefined : source?.cwd));
    publishLayout();
    // The shell holds typed input until its prompt is ready.
    if (restore?.resume && restore.cwd && await window.terminal.canResume(restore.cwd) && view.sessionId && allTabs().includes(tab)) {
      window.terminal.write(view.sessionId, `${resumeCommand(restore.resume)}\r`);
    }
  }
  catch (error) { if (allTabs().includes(tab)) { statusText.textContent = String(error); status.hidden = false; } }
  return tab;
}
// Drag a tab along the tab bar. The custom type keeps file-drop handlers and xterm from treating it as a paste.
const TAB_DRAG_TYPE = 'application/x-y-term-tab';
let dragged: Tab | undefined;
function clearDropMarks(): void { for (const item of tabs) delete item.wrapper.dataset.drop; }
/** The slot under the pointer: before the first tab whose middle is to the right of it. The list, not each tab, owns this, so the gaps between tabs work too. */
function dropSlot(clientX: number): number {
  const index = tabs.findIndex(item => { const box = item.wrapper.getBoundingClientRect(); return clientX < box.left + box.width / 2; });
  return index === -1 ? tabs.length : index;
}
function isTabDrag(event: DragEvent): boolean { return !!dragged && !!event.dataTransfer?.types.includes(TAB_DRAG_TYPE); }
tablist.addEventListener('dragover', event => {
  if (!dragged || !isTabDrag(event)) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = 'move';
  const slot = dropSlot(event.clientX);
  const from = tabs.indexOf(dragged);
  clearDropMarks();
  // Dropping next to itself would not move the tab, so no line.
  if (slot === from || slot === from + 1) return;
  if (slot < tabs.length) tabs[slot].wrapper.dataset.drop = 'before';
  else tabs[tabs.length - 1].wrapper.dataset.drop = 'after';
});
tablist.addEventListener('dragleave', event => {
  if (!(event.relatedTarget instanceof Node && tablist.contains(event.relatedTarget))) clearDropMarks();
});
tablist.addEventListener('drop', event => {
  if (!dragged || !isTabDrag(event)) return;
  event.preventDefault();
  const moving = dragged;
  clearDropMarks();
  if (!moveTab(tabs, tabs.indexOf(moving), dropSlot(event.clientX))) return;
  tablist.insertBefore(moving.wrapper, tabs[tabs.indexOf(moving) + 1]?.wrapper ?? null);
  renumberTabs();
  publishLayout();
});
function attachTabDrag(tab: Tab): void {
  const { wrapper } = tab;
  wrapper.draggable = true;
  wrapper.addEventListener('dragstart', event => {
    if (!event.dataTransfer) return;
    dragged = tab;
    event.dataTransfer.setData(TAB_DRAG_TYPE, tab.button.id);
    event.dataTransfer.effectAllowed = 'move';
    wrapper.dataset.dragging = 'true';
  });
  wrapper.addEventListener('dragend', () => {
    dragged = undefined;
    delete wrapper.dataset.dragging;
    clearDropMarks();
  });
}
let confirmingClose = false;
/** Asks first when the tab's agent is working, so a stray ⌘W doesn't kill it. */
async function requestCloseTab(tab = active): Promise<void> {
  if (!tab || confirmingClose) return;
  if (closeNeedsConfirmation(tab.agentStatus)) {
    confirmingClose = true;
    try {
      if (!await window.terminal.confirmCloseTab(tab.agent)) { if (tabs.includes(tab)) tab.view.focus(); return; }
    } finally { confirmingClose = false; }
  }
  closeTab(tab);
}
function closeTab(tab = active): void {
  if (!tab) return;
  if (!tabs.includes(tab)) return;
  removeFromSpace(tab);
  tab.panel.remove();
  void tab.view.close().catch(report);
  publishAttention();
  switchSpace(current);
}
function cycle(direction: number, from = current.history[0]): void {
  if (!from && tabs.length) select(tabs[0]);
  else if (from && tabs.length) select(tabs[(tabs.indexOf(from) + direction + tabs.length) % tabs.length]);
}
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
function displayPreferences() {
  return { ...preferences, theme: resolveTheme(preferences.theme, systemDark.matches) };
}

function applyPreferences(): void {
  const display = displayPreferences();
  document.documentElement.dataset.theme = display.theme;
  for (const tab of allTabs()) { tab.view.apply(display); tab.view.fit(); }
}
function openSettings(): void {
  for (const [key, value] of Object.entries(preferences)) {
    const input = settingsForm.elements.namedItem(key);
    if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = value === true;
    else if (input instanceof HTMLInputElement || input instanceof HTMLSelectElement) input.value = String(value);
  }
  element('settings-error').textContent = '';
  if (!settings.open) settings.showModal();
}
function find(backwards = false): void {
  const query = findInput.value;
  const found = active && query && (backwards ? active.view.search.findPrevious(query) : active.view.search.findNext(query));
  element('find-status').textContent = query && !found ? 'No match' : '';
}
function toggleSidebar(): void {
  const sidebar = element('sidebar');
  // Hiding a focused tab button would strand keyboard focus on an invisible element.
  const refocus = sidebar.contains(document.activeElement);
  sidebar.hidden = !sidebar.hidden;
  if (refocus) active?.view.focus();
}
function action(command: MenuAction): void {
  // App menus can fire while a modal owns focus; keep actions inside the dialog.
  if (document.querySelector('dialog[open]')) return;
  if (command === 'shortcuts') { shortcuts.showModal(); return; }
  if (!current || document.querySelector('.rename')) return;
  document.querySelector<HTMLElement>('.context-menu:popover-open')?.hidePopover();
  if (command === 'new-space') createSpace();
  else if (command === 'next-space' || command === 'previous-space') {
    switchSpace(spaces[(spaces.indexOf(current) + (command === 'next-space' ? 1 : -1) + spaces.length) % spaces.length]);
  } else if (command.startsWith('select-space-')) {
    const space = spaces[Number(command.slice(-1)) - 1];
    if (space) switchSpace(space);
  }
  else if (command === 'new-tab') void newTab().catch(report);
  else if (command === 'toggle-sidebar') toggleSidebar();
  else if (command === 'close-tab') void requestCloseTab().catch(report);
  else if (command === 'next-agent') jumpAgent(1);
  else if (command === 'previous-agent') jumpAgent(-1);
  else if (command === 'settings') openSettings();
  else if (command === 'keys') openKeys();
  else if (command === 'next-tab') cycle(1);
  else if (command === 'previous-tab') cycle(-1);
  else if (command.startsWith('select-tab-')) {
    const index = shortcutTabIndex(Number(command.slice(-1)), tabs.length);
    if (index !== undefined) select(tabs[index]);
  }
  else if (command === 'clear') active?.view.terminal.clear();
  else if (command === 'find') {
    findBar.hidden = false; findInput.focus(); findInput.select();
  }
  else if (command.startsWith('zoom-')) {
    const fontSize = command === 'zoom-reset' ? 14 : Math.max(9, Math.min(36, preferences.fontSize + (command === 'zoom-in' ? 1 : -1)));
    void window.terminal.savePreferences({ fontSize }).then(saved => { preferences = saved; applyPreferences(); }).catch(report);
  }
}
element('new-tab').onclick = () => { void newTab().catch(report); };
element('empty-new-tab').onclick = () => { void newTab().catch(report); };
element('settings-cancel').onclick = () => settings.close();
settings.addEventListener('close', () => { active?.view.focus(); if (active) clearAttention(active); });
for (const dialog of [shortcuts, element('keys')]) dialog.addEventListener('close', () => { active?.view.focus(); if (active) clearAttention(active); });
settingsForm.onsubmit = event => {
  event.preventDefault();
  const values = new FormData(settingsForm);
  const value = { ...Object.fromEntries(values), fontSize: Number(values.get('fontSize')), scrollback: Number(values.get('scrollback')), restoreSpaces: values.has('restoreSpaces'), resumeAgents: values.has('resumeAgents'), shellIntegration: values.has('shellIntegration') } as Partial<Preferences>;
  void window.terminal.savePreferences(value).then(saved => {
    preferences = saved; applyPreferences(); settings.close(); report('Settings saved. New tabs use the configured shell, directory and shell integration setting.');
  }).catch(error => { element('settings-error').textContent = String(error); });
};
findInput.oninput = () => find();
findInput.onkeydown = event => {
  if (event.key === 'Enter') { event.preventDefault(); find(event.shiftKey); }
  if (event.key === 'Escape') { event.preventDefault(); findBar.hidden = true; active?.view.focus(); }
};
element('find-next').onclick = () => find();
element('find-previous').onclick = () => find(true);
element('find-close').onclick = () => { findBar.hidden = true; active?.view.focus(); };
window.terminal.onStartupChange((restoreSpaces, resumeAgents) => {
  if (!preferences) return;
  Object.assign(preferences, { restoreSpaces, resumeAgents });
});
window.terminal.onAction(action);
window.terminal.onAttentionActivate(id => {
  const tab = allTabs().find(item => item.button.id === id);
  if (!tab) return;
  const dialog = document.querySelector('dialog[open]');
  if (dialog) dialog.addEventListener('close', () => { if (allTabs().includes(tab)) select(tab); }, { once: true });
  else select(tab);
});

window.addEventListener('focus', () => { if (active) clearAttention(active); });
document.addEventListener('visibilitychange', () => { if (active && isViewed(active)) clearAttention(active); });
window.addEventListener('beforeunload', () => {
  for (const tab of allTabs()) void tab.view.close();
  window.terminal.setAttentionCount(0);
});
async function restoreTabs(): Promise<void> {
  const restored = await window.terminal.takeRestoredTabs();
  if (!restored) {
    switchSpace(makeSpace(defaultSpace()));
    await newTab();
    return;
  }
  restored.spaces.forEach(makeSpace);
  switchSpace(spaces[restored.selected]);
  report(`Restored ${spaces.length} Space${spaces.length === 1 ? '' : 's'} · ${totalTabs()} tab${totalTabs() === 1 ? '' : 's'}`);
}
void window.terminal.getPreferences().then(value => {
  preferences = value;
  renderPanel = attachAgentPanel(value.agentPanel, agentPanel => {
    preferences.agentPanel = agentPanel;
    void window.terminal.savePreferences({ agentPanel }).catch(report);
  }, agentIcon, () => jumpAgent(1, true));
  systemDark.addEventListener('change', () => {
    if (preferences.theme === 'system') applyPreferences();
  });
  attachSidebarResize(element('sidebar'), element('sidebar-resize'), preferences.sidebarWidth, width => {
    preferences.sidebarWidth = width;
    void window.terminal.savePreferences({ sidebarWidth: width }).catch(report);
  });
  applyPreferences();
  // A missing font must not block the terminal, so fall through on failure.
  return Promise.allSettled([
    document.fonts.load(`16px ${HANGUL_FONT}`, '한'),
    document.fonts.load('16px "JetBrains Mono"'),
    document.fonts.load('bold 16px "JetBrains Mono"'),
  ]).then(restoreTabs).then(async () => {
    if ((await window.terminal.listKeys()).error) report('Stored keys could not be unlocked, so tabs opened without them. See Y-Term › Keys & Tokens…');
  });
}).catch(report);
