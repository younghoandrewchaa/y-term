import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { HANGUL_FONT, TerminalView } from './terminal-view.ts';
import { attachSidebarResize } from './sidebar-resize.ts';
import type { AttentionSignal } from '../shared/attention.ts';
import { AGENT_LABELS, resumeCommand } from '../shared/agent-resume.ts';
import { resolveTheme, type MenuAction, type Preferences, type RestoredTab } from '../shared/terminal-protocol.ts';
import type { UpdateState } from '../shared/update-protocol.ts';
import { agentStatusLabel, closeNeedsConfirmation, reduceAgentStatus } from '../shared/agent-status.ts';
import type { AgentStatusEvent, AgentStatusState } from '../shared/agent-status.ts';
import { inboxPosition, inboxQueue, inboxStep } from '../shared/inbox.ts';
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
const findBar = element('find-bar');
const findInput = element<HTMLInputElement>('find-input');
interface Tab { button: HTMLButtonElement; label: HTMLElement; wrapper: HTMLElement; panel: HTMLElement; view: TerminalView; cwd: string; destination?: string; remotePath?: string; shell: string; agent?: string; agentPid?: number; attention: boolean; agentStatus: AgentStatusState; statusLabel: HTMLElement; lastStatusNotification: number; opener?: Tab; number: HTMLElement; blockedAt?: number }
const tabs: Tab[] = [];
let active: Tab | undefined;
let preferences: Preferences;
let counter = 0;
// The Inbox shows `active` without selecting its tab; `blockedAt` orders the queue.
let inboxOpen = false;
let blockedSequence = 0;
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
  const busy = ['confirming', 'downloading', 'installing'].includes(state.status);
  const labels: Partial<Record<UpdateState['status'], string>> = {
    checking: 'Checking for updates…', available: `Version ${state.latestVersion} available`,
    confirming: 'Waiting for confirmation…', downloading: 'Downloading update…', installing: 'Installing and restarting…',
    error: state.message || 'Update failed. Try again.',
  };
  status.textContent = labels[state.status] || '';
  // Only a manual check confirms "up to date"; any later state change clears it.
  if (state.status !== 'idle') {
    upToDate = false;
    clearTimeout(upToDateTimer);
  }
  else if (upToDate) status.textContent = 'Y-Term is up to date';
  status.hidden = !status.textContent;
  button.hidden = !busy && state.status !== 'available' && state.status !== 'error';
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
  clearTimeout(tabNumbersTimer);
  tabNumbersTimer = undefined;
  if (show) element('sidebar').dataset.showTabNumbers = '';
  else delete element('sidebar').dataset.showTabNumbers;
}
// Capture phase: xterm handles keys on its textarea and must not hide them from this.
window.addEventListener('keydown', event => {
  if (event.key === 'Meta' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
    if (!event.repeat && tabNumbersTimer === undefined) tabNumbersTimer = setTimeout(() => showTabNumbers(true), 300);
  } else showTabNumbers(false);
}, true);
window.addEventListener('keyup', event => { if (event.key === 'Meta') showTabNumbers(false); }, true);
window.addEventListener('blur', () => showTabNumbers(false));
function updateHeader(): void {
  const title = active?.label.textContent || 'Y-Term';
  const position = inboxOpen ? inboxPosition(queue(), active) : undefined;
  element('active-title').textContent = !inboxOpen ? title : position ? `Inbox · ${position.position} of ${position.count} · ${title}` : 'Inbox';
  element('active-directory').textContent = (active?.destination ? active.remotePath : active?.cwd) || '';
  element('active-shell').textContent = active?.destination ? 'SSH' : active ? `${active.agent ?? active.shell} · Local` : 'Local';
  element('session-count').textContent = String(tabs.length);
  element('empty-state').hidden = tabs.length > 0;
}
function queue(): Tab[] { return inboxQueue(tabs, tab => tab.blockedAt); }
function renderInbox(): void {
  const waiting = queue();
  const count = element('inbox-count');
  count.textContent = String(waiting.length);
  count.hidden = !waiting.length;
  const inbox = element('inbox');
  if (inboxOpen) inbox.setAttribute('aria-current', 'true');
  else inbox.removeAttribute('aria-current');
  inbox.setAttribute('aria-label', waiting.length ? `Inbox, ${waiting.length} waiting` : 'Inbox');
  for (const tab of tabs) {
    // One tab stays reachable with Tab: the selected one, or the first while the Inbox is open.
    tab.button.tabIndex = (inboxOpen ? tab === tabs[0] : tab === active) ? 0 : -1;
    if (inboxOpen && tab === active) tab.wrapper.dataset.inInbox = 'true';
    else delete tab.wrapper.dataset.inInbox;
  }
  element('inbox-nav').hidden = !inboxOpen;
  for (const id of ['inbox-previous', 'inbox-next']) element<HTMLButtonElement>(id).disabled = !waiting.length;
  element<HTMLButtonElement>('inbox-go').disabled = !active;
  const bar = element('inbox-bar');
  // The shown agent went back to work: stay on it, so typing never lands in another agent.
  bar.hidden = !(inboxOpen && active && !inboxPosition(waiting, active));
  if (!bar.hidden) bar.textContent = waiting.length ? `Back to work · Next ⌘J · ${waiting.length} waiting` : 'Back to work · No other agents waiting';
  element('inbox-empty').hidden = !(inboxOpen && !active);
  updateHeader();
  // Nothing on screen to interrupt, so a new arrival shows at once.
  if (inboxOpen && !active && waiting.length) openInbox(waiting[0]);
}
/** Opens the Inbox on `tab`, else on the current tab if it is waiting, else on the oldest waiting agent. */
function openInbox(tab?: Tab): void {
  inboxOpen = true;
  show(tab ?? (active?.blockedAt !== undefined ? active : queue()[0]));
  // Focus must leave the hidden terminal, or keystrokes would reach an agent nobody can see.
  if (!active) element(element('sidebar').hidden ? 'inbox-empty' : 'inbox').focus();
}
function isViewed(tab: Tab): boolean {
  return active === tab && windowActive && document.visibilityState === 'visible' && !document.querySelector('dialog[open]');
}
function hasAttention(tab: Tab): boolean {
  const label = agentStatusLabel(tab.agentStatus);
  return tab.attention || label === 'Blocked' || label === 'Done';
}
function publishAttention(): void { window.terminal.setAttentionCount(tabs.filter(hasAttention).length); }
function renderTabStatus(tab: Tab): void {
  const label = agentStatusLabel(tab.agentStatus);
  tab.statusLabel.textContent = label ?? '';
  tab.statusLabel.hidden = !label;
  if (label) tab.wrapper.dataset.agentStatus = label.toLowerCase();
  else delete tab.wrapper.dataset.agentStatus;
  if (hasAttention(tab)) tab.wrapper.dataset.attention = 'true';
  else delete tab.wrapper.dataset.attention;
  const description = [label ? `Agent status: ${label}` : '', tab.attention ? 'Needs attention' : ''].filter(Boolean).join('. ');
  if (description) tab.button.setAttribute('aria-description', description);
  else tab.button.removeAttribute('aria-description');
  publishAttention();
}
function updateAgentStatus(tab: Tab, event: AgentStatusEvent): void {
  if (!tabs.includes(tab)) return;
  const before = agentStatusLabel(tab.agentStatus);
  tab.agentStatus = reduceAgentStatus(tab.agentStatus, event);
  const label = agentStatusLabel(tab.agentStatus);
  renderTabStatus(tab);
  if (label !== before) {
    tab.blockedAt = label === 'Blocked' ? ++blockedSequence : undefined;
    renderInbox();
  }
  if (label !== before && (label === 'Blocked' || label === 'Done') && !isViewed(tab)) {
    // A program can report at output speed; keep desktop notifications bounded.
    const now = Date.now();
    if (now - tab.lastStatusNotification < 1000) return;
    tab.lastStatusNotification = now;
    window.terminal.notifyAttention(tab.button.id, tab.label.textContent || 'Y-Term',
      label === 'Blocked' ? `Waiting for you in ${directoryName(tab.cwd)}` : `Finished in ${directoryName(tab.cwd)}`);
  }
}
// Main keeps the sidebar order so an update restart can reopen the same tabs.
function publishLayout(): void {
  window.terminal.setLayout(tabs.flatMap(tab => tab.view.sessionId ?? []), active?.view.sessionId);
}
function needsAttention(tab: Tab, signal: AttentionSignal): void {
  // The user is already looking at it; repeated signals collapse until it is seen.
  if (!tabs.includes(tab) || isViewed(tab) || tab.attention) return;
  tab.attention = true;
  renderTabStatus(tab);
  window.terminal.notifyAttention(tab.button.id, signal.title || tab.label.textContent || 'Y-Term', signal.body || `Needs your attention in ${directoryName(tab.cwd)}`);
}
function clearAttention(tab: Tab): void {
  tab.attention = false;
  if (isViewed(tab)) tab.agentStatus = reduceAgentStatus(tab.agentStatus, { type: 'viewed' });
  renderTabStatus(tab);
}
function select(tab: Tab): void {
  inboxOpen = false;
  show(tab);
}
/** Shows a tab's panel. In the Inbox no tab is selected: the Inbox row is. */
function show(tab: Tab | undefined): void {
  active = tab;
  if (tab) clearAttention(tab);
  for (const item of tabs) {
    const selected = !inboxOpen && item === tab;
    item.button.setAttribute('aria-selected', String(selected));
    item.panel.hidden = item !== tab;
  }
  renderInbox();
  publishLayout();
  if (!tab) return;
  tab.button.scrollIntoView({ block: 'nearest' });
  tab.view.focus();
}
async function newTab(restore?: RestoredTab): Promise<Tab | undefined> {
  if (tabs.length >= 32) { report('Close a tab before opening another (maximum 32 tabs).'); return; }
  // A restored tab starts in its saved directory instead of the active tab's.
  const source = restore ? undefined : active;
  const sourceId = source?.view.sessionId;
  const n = ++counter;
  const wrapper = document.createElement('div'); wrapper.className = 'tab'; wrapper.setAttribute('role', 'presentation');
  const button = document.createElement('button'); button.setAttribute('role', 'tab'); button.id = `tab-${n}`;
  const label = document.createElement('span'); label.className = 'tab-label'; label.textContent = `Shell ${n}`;
  const directory = document.createElement('span'); directory.className = 'tab-directory';
  const statusLabel = document.createElement('span'); statusLabel.className = 'tab-agent-status'; statusLabel.hidden = true;
  const meta = document.createElement('span'); meta.className = 'tab-meta'; meta.append(directory, statusLabel);
  const initialCwd = restore ? restore.cwd ?? preferences.cwd : active?.cwd || preferences.cwd;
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
    label.textContent = title || `Shell ${n}`;
    button.title = label.textContent;
    if (active?.button === button) updateHeader();
  }, value => {
    statusText.textContent = value; status.hidden = false;
  }, cwd => {
    tab.cwd = cwd;
    if (!tab.destination) directory.textContent = directoryName(cwd);
    if (active === tab) updateHeader();
  }, (agent, agentPid) => {
    if (tab.agent && (tab.agent !== agent || tab.agentPid !== agentPid)) updateAgentStatus(tab, { type: 'reset' });
    tab.agent = agent;
    tab.agentPid = agentPid;
    const icon = element<HTMLTemplateElement>(agent ? 'agent-icon' : 'session-icon').content.cloneNode(true) as DocumentFragment;
    if (agent) icon.querySelector('svg')?.setAttribute('aria-label', `${agent} running`);
    button.querySelector('svg')?.replaceWith(icon);
    if (agent) wrapper.dataset.agent = agent;
    else delete wrapper.dataset.agent;
    if (active === tab) updateHeader();
  }, signal => needsAttention(tab, signal), report => updateAgentStatus(tab, { type: 'report', report, viewed: isViewed(tab) }),
  () => { if (tab.destination) showRemote(); updateAgentStatus(tab, { type: 'reset' }); }, showRemote);
  function showRemote(destination?: string, path?: string): void {
    tab.destination = destination;
    tab.remotePath = path;
    label.textContent = destination || shellTitle || `Shell ${n}`;
    directory.textContent = destination ? (path ? directoryName(path) : 'SSH') : directoryName(tab.cwd);
    button.title = destination && path ? `${destination} · ${path}` : label.textContent;
    if (active === tab) updateHeader();
  }
  const tab: Tab = { button, label, wrapper, panel, view, cwd: initialCwd, shell: preferences.shell.split('/').pop() || preferences.shell,
    attention: false, agentStatus: { unseenCompletion: false }, statusLabel, lastStatusNotification: 0, opener: source, number };
  const index = insertAfterOpener(tabs, tab, source, item => item.opener);
  tablist.insertBefore(wrapper, tablist.children[index] ?? null);
  renumberTabs();
  view.terminal.onData(() => clearAttention(tab));
  button.onclick = () => select(tab);
  close.onclick = () => void requestCloseTab(tab).catch(report);
  attachTabDrag(tab);
  button.onkeydown = event => {
    if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault(); cycle(event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1, tab); active?.button.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault(); select(tabs[event.key === 'Home' ? 0 : tabs.length - 1]); active?.button.focus();
    }
  };
  select(tab);
  try {
    await view.start(sourceId, restore?.cwd);
    publishLayout();
    // The shell holds typed input until its prompt is ready.
    if (restore?.resume && view.sessionId) window.terminal.write(view.sessionId, `${resumeCommand(restore.resume)}\r`);
  }
  catch (error) { if (tabs.includes(tab)) { statusText.textContent = String(error); status.hidden = false; } }
  return tab;
}
// Drag a tab up or down the sidebar. The custom type keeps file-drop handlers and xterm from treating it as a paste.
const TAB_DRAG_TYPE = 'application/x-y-term-tab';
let dragged: Tab | undefined;
function clearDropMarks(): void { for (const item of tabs) delete item.wrapper.dataset.drop; }
/** The slot under the pointer: before the first tab whose middle is below it. The list, not each tab, owns this, so the gaps between tabs work too. */
function dropSlot(clientY: number): number {
  const index = tabs.findIndex(item => { const box = item.wrapper.getBoundingClientRect(); return clientY < box.top + box.height / 2; });
  return index === -1 ? tabs.length : index;
}
function isTabDrag(event: DragEvent): boolean { return !!dragged && !!event.dataTransfer?.types.includes(TAB_DRAG_TYPE); }
tablist.addEventListener('dragover', event => {
  if (!dragged || !isTabDrag(event)) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = 'move';
  const slot = dropSlot(event.clientY);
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
  if (!moveTab(tabs, tabs.indexOf(moving), dropSlot(event.clientY))) return;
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
  const index = tabs.indexOf(tab); if (index === -1) return;
  tabs.splice(index, 1); tab.wrapper.remove(); tab.panel.remove();
  detachOpener(tabs, tab);
  renumberTabs();
  publishAttention();
  void tab.view.close().catch(report);
  publishLayout();
  if (active === tab) {
    active = undefined;
    const next = tabs[Math.min(index, tabs.length - 1)];
    if (inboxOpen && next) openInbox(queue()[0]);
    else if (next) select(next);
    else {
      inboxOpen = false;
      report('No open shells. Press ⌘T to start a new session.');
      element('empty-state').hidden = false;
      element('empty-new-tab').focus();
    }
  }
  renderInbox();
}
function cycle(direction: number, from = active): void {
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
  for (const tab of tabs) { tab.view.apply(display); tab.view.fit(); }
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
  if (command === 'new-tab') void newTab().catch(report);
  else if (command === 'toggle-sidebar') toggleSidebar();
  // Closing from the Inbox would end whichever agent happens to be shown.
  else if (command === 'close-tab') { if (!inboxOpen) void requestCloseTab().catch(report); }
  else if (command === 'inbox') openInbox(inboxOpen ? inboxStep(queue(), active, 1) : undefined);
  else if (command === 'settings') openSettings();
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
    void window.terminal.savePreferences({ ...preferences, fontSize }).then(saved => { preferences = saved; applyPreferences(); }).catch(report);
  }
}
element('new-tab').onclick = () => { void newTab().catch(report); };
element('empty-new-tab').onclick = () => { void newTab().catch(report); };
element('settings-cancel').onclick = () => settings.close();
settings.addEventListener('close', () => { active?.view.focus(); if (active) clearAttention(active); });
settingsForm.onsubmit = event => {
  event.preventDefault();
  const values = new FormData(settingsForm);
  const value = { ...preferences, ...Object.fromEntries(values), fontSize: Number(values.get('fontSize')), scrollback: Number(values.get('scrollback')), shellIntegration: values.has('shellIntegration') } as Preferences;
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
window.terminal.onAction(action);
window.terminal.onAttentionActivate(id => {
  const tab = tabs.find(item => item.button.id === id);
  if (!tab || document.querySelector('dialog[open]')) return;
  if (tab.blockedAt !== undefined) openInbox(tab);
  else select(tab);
});
element('inbox').onclick = () => openInbox();
element('inbox-previous').onclick = () => openInbox(inboxStep(queue(), active, -1));
element('inbox-next').onclick = () => openInbox(inboxStep(queue(), active, 1));
element('inbox-go').onclick = () => { if (active) select(active); };
window.addEventListener('focus', () => { if (active) clearAttention(active); });
document.addEventListener('visibilitychange', () => { if (active && isViewed(active)) clearAttention(active); });
window.addEventListener('beforeunload', () => {
  for (const tab of tabs) void tab.view.close();
  window.terminal.setAttentionCount(0);
});
async function restoreTabs(): Promise<void> {
  const restored = await window.terminal.takeRestoredTabs();
  if (!restored?.tabs.length) { await newTab(); return; }
  const opened: (Tab | undefined)[] = [];
  for (const tab of restored.tabs) opened.push(await newTab(tab));
  const selected = opened[restored.active] ?? opened.findLast(Boolean);
  if (selected && tabs.includes(selected)) select(selected);
  const agents = [...new Set(restored.tabs.flatMap(tab => tab.resume ? AGENT_LABELS[tab.resume.agent] : []))];
  report(`Reopened ${restored.tabs.length} ${restored.tabs.length === 1 ? 'tab' : 'tabs'} after updating${agents.length ? ` and resumed ${agents.join(' and ')} sessions` : ''}.`);
}
void window.terminal.getPreferences().then(value => {
  preferences = value;
  systemDark.addEventListener('change', () => {
    if (preferences.theme === 'system') applyPreferences();
  });
  attachSidebarResize(element('sidebar'), element('sidebar-resize'), preferences.sidebarWidth, width => {
    preferences.sidebarWidth = width;
    void window.terminal.savePreferences({ ...preferences }).catch(report);
  });
  applyPreferences();
  // A missing font must not block the terminal, so fall through on failure.
  return Promise.allSettled([
    document.fonts.load(`16px ${HANGUL_FONT}`, '한'),
    document.fonts.load('16px "JetBrains Mono"'),
    document.fonts.load('bold 16px "JetBrains Mono"'),
  ]).then(restoreTabs);
}).catch(report);
