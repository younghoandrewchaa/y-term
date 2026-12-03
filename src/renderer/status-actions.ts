import type { Terminal } from '@xterm/xterm';
import { isStatusCommand, parseStatusLine } from '../shared/status-list.ts';
import { textEnd } from './branch-actions.ts';
import type { CommandBlock } from './shell-integration.ts';

export interface StatusLine { line: number; path: string; end: number }

const MAX_FILES = 500;
// A plus over a minus, split by a diagonal: the usual sign for a diff.
const DIFF = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M4.5 2.5v5M2 5h5M9 11.5h5M12.5 3.5l-9 9"/></svg>';

/** Lines of a successful `git status` block that name a file with changes to compare; `end` is the cell after the path. */
export function statusLines(terminal: Pick<Terminal, 'buffer' | 'cols'>, block: CommandBlock): StatusLine[] {
  const buffer = terminal.buffer.active;
  if (buffer.type !== 'normal' || !block.output || !block.end || block.exitCode !== 0 || !isStatusCommand(block.command)) return [];
  const lines: StatusLine[] = [];
  for (let y = block.output.line; y < block.end.line && lines.length < MAX_FILES; y++) {
    const line = buffer.getLine(y);
    // Paths that wrap are skipped rather than decorated across rows.
    if (!line || line.isWrapped || buffer.getLine(y + 1)?.isWrapped) continue;
    const path = parseStatusLine(line.translateToString(true));
    if (path) lines.push({ line: y, path, end: textEnd(line, terminal.cols) });
  }
  return lines;
}

/** Adds a diff button after each changed file in `git status` output. */
export function decorateStatus(terminal: Terminal, block: CommandBlock, diff: (path: string) => Promise<void>,
  status: (message: string) => void): void {
  const buffer = terminal.buffer.active;
  const cursor = buffer.baseY + buffer.cursorY;
  for (const { line, path, end } of statusLines(terminal, block)) {
    if (end + 3 > terminal.cols) continue;
    const marker = terminal.registerMarker(line - cursor);
    if (!marker) continue;
    const decoration = terminal.registerDecoration({ marker, x: end + 1, width: 2 });
    if (!decoration) { marker.dispose(); continue; }
    decoration.onRender(element => {
      if (element.classList.contains('file-actions')) return;
      element.classList.add('file-actions');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'file-diff';
      button.title = `Open diff of ${path} in VS Code`;
      button.setAttribute('aria-label', button.title);
      button.innerHTML = DIFF;
      element.append(button);
      // Keep the click from starting a text selection.
      element.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
      button.addEventListener('click', event => {
        event.stopPropagation();
        diff(path).catch(error => status(String(error)));
      });
    });
  }
}
