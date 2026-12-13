import { colours, icons, type SpaceInfo } from '../shared/spaces.ts';

export function iconFor(info: SpaceInfo): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[info.icon]);
  svg.append(path);
  svg.style.color = 'var(--' + colours[info.colour] + ')';
  return svg;
}

export function editName(target: HTMLElement, value: string, commit: (name: string) => void, cancel = () => {}): void {
  const input = document.createElement('input');
  input.className = 'rename';
  input.maxLength = 100;
  input.value = value.slice(0, 100);
  input.setAttribute('aria-label', 'Name');
  const finish = (save: boolean) => {
    if (!input.isConnected) return;
    input.onblur = null;
    input.replaceWith(target);
    if (save) commit(input.value.replace(/[\x00-\x1f]/g, ' ').trim());
    else cancel();
  };
  input.onblur = () => finish(true);
  input.onkeydown = event => {
    if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    finish(event.key === 'Enter');
  };
  input.onclick = event => event.stopPropagation();
  target.replaceWith(input);
  input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  input.focus();
  input.select();
}

type Item = [string, (() => void) | Item[], boolean?];
export function popup(event: MouseEvent, items: Item[]): void {
  event.preventDefault();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.popover = 'auto';
  const fill = (entries: Item[]) => {
    menu.replaceChildren();
    for (const [label, action, disabled] of entries) {
      const button = document.createElement('button');
      button.textContent = label;
      button.disabled = !!disabled;
      button.onclick = () => {
        if (Array.isArray(action)) { fill(action); return; }
        menu.hidePopover();
        action();
      };
      menu.append(button);
    }
    menu.style.left = Math.max(0, Math.min(event.clientX, innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(event.clientY, innerHeight - menu.offsetHeight)) + 'px';
    menu.querySelector<HTMLButtonElement>('button:enabled')?.focus();
  };
  menu.ontoggle = () => { if (!menu.matches(':popover-open')) menu.remove(); };
  document.body.append(menu);
  menu.showPopover();
  fill(items);
}

export function customize(space: SpaceInfo, save: () => void): void {
  const dialog = document.createElement('dialog');
  const draft = { icon: space.icon, colour: space.colour };
  const render = () => {
    const heading = document.createElement('h1');
    heading.textContent = space.name;
    dialog.replaceChildren(heading);
    for (const key of ['icon', 'colour'] as const) {
      const group = document.createElement('div');
      group.className = 'choices';
      for (const name of Object.keys(key === 'icon' ? icons : colours)) {
        const button = document.createElement('button');
        button.title = name;
        button.setAttribute('aria-label', name);
        button.setAttribute('aria-pressed', String(draft[key] === name));
        button.append(iconFor({ ...space, ...draft, [key]: name }));
        button.onclick = () => { Object.assign(draft, { [key]: name }); render(); dialog.querySelector<HTMLButtonElement>('[title="' + name + '"]')?.focus(); };
        group.append(button);
      }
      dialog.append(group);
    }
    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    for (const label of ['Cancel', 'Save']) {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => {
        if (label === 'Save') { Object.assign(space, draft); save(); }
        dialog.close();
      };
      actions.append(button);
    }
    dialog.append(actions);
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  render();
  dialog.showModal();
}
