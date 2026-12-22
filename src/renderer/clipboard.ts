import type { Terminal } from '@xterm/xterm';

export function decodeOsc52(data: string): string | undefined {
  // Only the default and system clipboard. Never answer queries or clear it.
  if (data.length > 1_400_002 || !/^(?:c)?;[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
  try {
    const bytes = atob(data.slice(data.indexOf(';') + 1));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes, c => c.charCodeAt(0)));
    if (text && !text.includes('\0')) return text;
  } catch {
    // Invalid base64 or UTF-8 from the terminal.
  }
}

export function attachClipboard(terminal: Terminal, host: HTMLElement, status: (message: string) => void) {
  // Mouse-aware programs such as Claude Code copy on button release. Allow
  // one response, with time for an SSH round trip, in this terminal only.
  let deadline = 0;
  const arm = () => { deadline = performance.now() + 3000; };
  const lifetime = new AbortController();
  const capture = { capture: true, signal: lifetime.signal };
  let gesture: AbortController | undefined;
  const cancel = () => { gesture?.abort(); deadline = 0; };
  host.addEventListener('mousedown', event => {
    cancel();
    const tracking = terminal.modes.mouseTrackingMode !== 'none';
    // Preserve Option-drag column selection at ordinary prompts.
    terminal.options.macOptionClickForcesSelection = tracking;
    if (!tracking || event.button !== 0 || event.altKey || !event.isTrusted) return;
    gesture = new AbortController();
    const options = { capture: true, signal: gesture.signal };
    let dragged = false;
    document.addEventListener('mousemove', move => {
      if (move.buttons & 1) dragged = true;
    }, options);
    document.addEventListener('mouseup', release => {
      gesture?.abort();
      if (release.isTrusted && release.button === 0 && (dragged || event.detail >= 2)) arm();
    }, options);
  }, capture);
  window.addEventListener('blur', cancel, capture);
  host.addEventListener('copy', event => {
    if (event.isTrusted && !terminal.hasSelection()) arm();
  }, capture);
  host.addEventListener('focusout', cancel, capture);
  terminal.parser.registerOscHandler(52, data => {
    if (performance.now() >= deadline || !document.hasFocus() || !host.contains(document.activeElement) || host.closest('[hidden]')) return true;
    const text = decodeOsc52(data);
    if (text) {
      deadline = 0;
      void window.terminal.copyText(text).catch(error => status(String(error)));
    }
    return true;
  });
  return () => { cancel(); lifetime.abort(); };
}
