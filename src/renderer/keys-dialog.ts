import type { KeyList } from '../shared/terminal-protocol.ts';

/** Electron prefixes errors from the main process with the channel name. */
const reason = (error: unknown) => String(error).replace(/^Error: Error invoking remote method '[^']+': /, '').replace(/^Error: /, '');

/** Wires the Keys & Tokens dialog and returns a function that opens it. */
export function attachKeysDialog(dialog: HTMLDialogElement): () => void {
  const find = <T extends HTMLElement>(id: string) => dialog.querySelector<T>(`#${id}`)!;
  const list = find('keys-list'), form = find<HTMLFormElement>('keys-form'), submit = find<HTMLButtonElement>('keys-submit');
  const message = find('keys-message'), failure = find('keys-error');
  const name = form.elements.namedItem('name') as HTMLInputElement;
  const value = form.elements.namedItem('value') as HTMLInputElement;
  let replacing: string | undefined;

  function say(text = '', error = ''): void { message.textContent = text; failure.textContent = error; }
  function edit(key?: string): void {
    replacing = key;
    form.reset();
    name.value = key ?? '';
    name.readOnly = key !== undefined;
    submit.textContent = key === undefined ? 'Add Key' : 'Replace Value';
    find('keys-cancel').hidden = key === undefined;
    (key === undefined ? name : value).focus();
  }
  async function attempt(task: () => Promise<void>): Promise<void> {
    say();
    try { await task(); } catch (error) { say('', reason(error)); }
  }
  function render({ names, error }: KeyList): void {
    list.replaceChildren(...names.map(key => {
      const row = document.createElement('li');
      const label = document.createElement('code');
      label.textContent = key;
      const button = (text: string, run: () => void) => {
        const control = document.createElement('button');
        control.type = 'button';
        control.textContent = text;
        control.setAttribute('aria-label', `${text} ${key}`);
        control.onclick = run;
        return control;
      };
      const remove = button('Delete', () => void attempt(async () => {
        const result = await window.terminal.deleteKey(key);
        render(result);
        if (!result.names.includes(key)) { edit(); say(`Deleted ${key}.`); }
      }));
      remove.className = 'key-delete';
      row.append(label,
        button('Copy', () => void attempt(async () => { await window.terminal.copyKey(key); say(`Copied ${key}.`); })),
        button('Replace', () => { say(); edit(key); }), remove);
      return row;
    }));
    find('keys-empty').hidden = names.length > 0 || !!error;
    find('keys-locked').hidden = !error;
    form.hidden = !!error;
    if (error) failure.textContent = error;
  }

  form.onsubmit = event => {
    event.preventDefault();
    if (submit.disabled) return;
    const key = name.value.trim(), existing = replacing;
    submit.disabled = true;
    void attempt(async () => {
      render(await (existing === undefined ? window.terminal.addKey(key, value.value) : window.terminal.replaceKey(existing, value.value)));
      edit();
      say(`${existing === undefined ? 'Added' : 'Replaced'} ${key}. New tabs will use it.`);
    }).finally(() => { submit.disabled = false; });
  };
  // A text field silently joins pasted lines, which would store a broken key.
  value.addEventListener('paste', event => {
    if (!/[\r\n]/.test(event.clipboardData?.getData('text').trim() ?? '')) return;
    event.preventDefault();
    say('', 'The value must be a single line.');
  });
  find('keys-cancel').onclick = () => { say(); edit(); };
  find('keys-retry').onclick = () => void attempt(async () => render(await window.terminal.retryKeys()));
  find('keys-reset').onclick = () => void attempt(async () => render(await window.terminal.resetKeys()));
  find('keys-done').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { form.reset(); say(); });

  return () => {
    dialog.showModal();
    edit();
    void attempt(async () => render(await window.terminal.listKeys()));
  };
}
