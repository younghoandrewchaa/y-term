import { agentPriority } from '../shared/agents.ts';
import type { Preferences } from '../shared/terminal-protocol.ts';

type Settings = NonNullable<Preferences['agentPanel']>;
interface Row {
  id: string;
  agent: string;
  detail: string;
  status?: string;
  selected: boolean;
  select: () => void;
}

export function attachAgentPanel(initial: Settings | undefined, save: (settings: Settings) => void,
  icon: (name: string) => SVGSVGElement, nextWaiting: () => void) {
  const panel = document.getElementById('agents')!;
  const list = document.getElementById('agent-list')!;
  const toggle = document.getElementById('agent-toggle')!;
  const sort = document.getElementById('agent-sort')!;
  const waiting = document.getElementById('agent-waiting')!;
  const divider = document.getElementById('agent-divider')!;
  const settings = { height: 50, collapsed: false, priority: true, ...initial };
  let rows: Row[] = [];
  let previous = '';
  function render() {
    panel.hidden = !rows.length;
    panel.style.height = settings.collapsed ? 'auto' : settings.height + '%';
    divider.hidden = list.hidden = settings.collapsed;
    toggle.setAttribute('aria-expanded', String(!settings.collapsed));
    divider.setAttribute('aria-valuenow', String(settings.height));
    sort.title = settings.priority ? 'Sorted by priority · Sort by Space' : 'Sorted by Space · Sort by priority';
    sort.setAttribute('aria-label', sort.title);
    sort.textContent = settings.priority ? '⇅' : '≡';
    const count = rows.filter(row => row.status === 'Waiting').length;
    waiting.hidden = !count;
    waiting.textContent = count + ' waiting';
    const ordered = settings.priority ? [...rows].sort((a,b) => agentPriority(a.status) - agentPriority(b.status)) : rows;
    const key = JSON.stringify(ordered);
    if (previous === key) return;
    previous = key;
    const focus = document.activeElement;
    const focusedId = focus instanceof HTMLElement && list.contains(focus) ? focus.dataset.tab : undefined;
    const scroll = list.scrollTop;
    list.replaceChildren(...ordered.map(row => {
      const button = document.createElement('button');
      button.className = 'agent-row';
      button.dataset.tab = row.id;
      button.setAttribute('aria-current', String(row.selected));
      const label = document.createElement('span');
      const detail = document.createElement('small');
      const status = document.createElement('i');
      const name = row.agent === 'Claude' ? 'Claude Code' : row.agent;
      label.textContent = name;
      detail.textContent = row.detail;
      label.append(detail);
      status.dataset.status = row.status ?? 'Unknown';
      button.title = [name, row.detail, status.dataset.status].join(' · ');
      button.setAttribute('aria-label', button.title);
      button.append(icon(row.agent), label, status);
      button.onclick = row.select;
      return button;
    }));
    list.scrollTop = scroll;
    if (focusedId) list.querySelector<HTMLElement>('[data-tab="' + CSS.escape(focusedId) + '"]')?.focus();
  }
  function commit() { render(); save({ ...settings }); }
  toggle.onclick = () => { settings.collapsed = !settings.collapsed; commit(); };
  sort.onclick = () => { settings.priority = !settings.priority; commit(); };
  waiting.onclick = nextWaiting;
  function resize(value: number) {
    settings.height = Math.min(85, Math.max(15, Math.round(value)));
    render();
  }
  divider.onpointerdown = event => { if (!event.button) divider.setPointerCapture(event.pointerId); };
  divider.onpointermove = event => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    resize(100 * (panel.getBoundingClientRect().bottom - event.clientY) / panel.parentElement!.clientHeight);
  };
  divider.onlostpointercapture = commit;
  divider.ondblclick = () => { resize(50); commit(); };
  divider.onkeydown = event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    resize(settings.height + (event.key === 'ArrowUp' ? 5 : -5));
    commit();
  };
  return (items: Row[]) => { rows = items; render(); };
}
