import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { attachThemeReports } from '../src/renderer/theme-reports.ts';

const { Terminal } = createRequire(import.meta.url)('@xterm/xterm') as typeof import('@xterm/xterm');

test('terminal reports the current theme and only sends subscribed changes', async () => {
  const terminal = new Terminal({ allowProposedApi: true });
  const replies: string[] = [];
  terminal.onData(data => replies.push(data));
  const update = attachThemeReports(terminal.parser, data => replies.push(data));
  const write = (data: string) => new Promise<void>(resolve => terminal.write(data, resolve));
  update(true);
  await write('\x1b[?996n\x1b[?2031$p\x1b[?2031;2004h\x1b[?2031$p');
  assert.equal(terminal.modes.bracketedPasteMode, true);
  update(false);
  update(false);
  await write('\x1b[?2031l');
  update(true);
  await write('\x1b[?2031h\x1bc');
  update(false);
  assert.deepEqual(replies, ['\x1b[?997;1n', '\x1b[?2031;2$y', '\x1b[?2031;1$y', '\x1b[?997;2n']);
  terminal.dispose();
});
