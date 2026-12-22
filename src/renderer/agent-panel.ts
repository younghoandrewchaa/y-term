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
interface Item { button: HTMLButtonElement; name: Text; detail: HTMLElement; status: HTMLElement; agent?: string }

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
  let order: string[] = [];
  const items = new Map<string, Item>();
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
    const sorted = settings.priority ? [...rows].sort((a,b) => agentPriority(a.status) - agentPriority(b.status)) : rows;
    // Hold rows still under the pointer so a status change can't redirect a click. New rows go last.
    const position = (row: Row) => { const index = order.indexOf(row.id); return index < 0 ? order.length : index; };
    const ordered = list.matches(':hover') ? [...sorted].sort((a,b) => position(a) - position(b)) : sorted;
    const key = JSON.stringify(ordered);
    if (previous === key) return;
    previous = key;
    // Update rows in place: replacing one between press and release would lose the click.
    const buttons = ordered.map(row => {
      const item = items.get(row.id) ?? createItem(row.id);
      updateItem(item, row);
      return item.button;
    });
    const ids = ordered.map(row => row.id);
    for (const [id, { button }] of items) {
      if (ids.includes(id)) continue;
      button.remove();
      items.delete(id);
    }
    order = ids;
    if (buttons.every((button, index) => list.children[index] === button)) return;
    const focused = buttons.find(button => button === document.activeElement);
    const scroll = list.scrollTop;
    // Appending leaves existing rows attached, so a press in progress survives a new agent.
    const attached = buttons.filter(button => button.parentElement === list);
    if (attached.every((button, index) => button === buttons[index] && list.children[index] === button)) list.append(...buttons.slice(attached.length));
    else list.replaceChildren(...buttons);
    list.scrollTop = scroll;
    focused?.focus();
  }
  function createItem(id: string): Item {
    const button = document.createElement('button');
    button.className = 'agent-row';
    button.dataset.tab = id;
    const label = document.createElement('span');
    const name = document.createTextNode('');
    const detail = document.createElement('small');
    const status = document.createElement('i');
    label.append(name, detail);
    button.append(label, status);
    const item = { button, name, detail, status };
    items.set(id, item);
    return item;
  }
  function updateItem(item: Item, row: Row): void {
    const { button, name, detail, status } = item;
    if (item.agent !== row.agent) {
      button.querySelector('svg')?.remove();
      button.prepend(icon(row.agent));
      item.agent = row.agent;
    }
    name.data = row.agent === 'Claude' ? 'Claude Code' : row.agent;
    detail.textContent = row.detail;
    status.dataset.status = row.status ?? 'Unknown';
    button.title = [name.data, row.detail, status.dataset.status].join(' · ');
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-current', String(row.selected));
    button.onclick = row.select;
  }
  list.onpointerleave = render;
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
  return (next: Row[]) => { rows = next; render(); };
}
