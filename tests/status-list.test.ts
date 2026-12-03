import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Terminal as XtermTerminal } from '@xterm/xterm';
import { isStatusCommand, parseStatusLine } from '../src/shared/status-list.ts';
import { statusLines } from '../src/renderer/status-actions.ts';
import { CommandTracker } from '../src/renderer/shell-integration.ts';
import type { CommandBlock } from '../src/renderer/shell-integration.ts';

const { Terminal } = createRequire(import.meta.url)('@xterm/xterm') as { Terminal: typeof XtermTerminal };
const osc = (body: string) => `\x1b]${body}\x07`;

test('recognises whole-repository git status commands', () => {
  for (const command of ['git status', '  git  status ', 'git --no-pager status', 'git status -s', 'git status --short --branch', 'git status -sb', 'git status --long']) {
    assert.equal(isStatusCommand(command), true, command);
  }
  for (const command of [undefined, '', 'git status src', 'git status --porcelain', 'git status -uno', 'cd x && git status', 'git status; rm x', 'echo git status', 'git stash']) {
    assert.equal(isStatusCommand(command), false, String(command));
  }
});

test('parses files with changes to compare', () => {
  assert.equal(parseStatusLine('        modified:   src/app.ts'), 'src/app.ts');
  assert.equal(parseStatusLine('\tmodified:   ../outside.ts'), '../outside.ts');
  assert.equal(parseStatusLine('        renamed:    old.ts -> new name.ts'), 'new name.ts');
  assert.equal(parseStatusLine('        typechange: link'), 'link');
  assert.equal(parseStatusLine('        modified:   "with \\"quote\\".ts"'), 'with "quote".ts');
  assert.equal(parseStatusLine('        modified:   "caf\\303\\251.ts"'), undefined);
  assert.equal(parseStatusLine(' M src/app.ts'), 'src/app.ts');
  assert.equal(parseStatusLine('MM src/app.ts'), 'src/app.ts');
  assert.equal(parseStatusLine('R  old.ts -> new.ts'), 'new.ts');
  for (const line of ['        new file:   added.ts', '        deleted:    gone.ts', '        both modified:   x.ts', '        untracked.ts',
    '?? untracked.ts', 'A  added.ts', ' D gone.ts', 'UU conflict.ts', 'On branch main', 'Changes not staged for commit:', '## main...origin/main', '']) {
    assert.equal(parseStatusLine(line), undefined, line);
  }
});

async function run(command: string, output: string, exitCode = 0, cols = 40) {
  const terminal = new Terminal({ cols, rows: 10, allowProposedApi: true });
  const commands = new CommandTracker(terminal);
  commands.nonce = 'n';
  const finished: CommandBlock[] = [];
  commands.finished = block => finished.push(block);
  await new Promise<void>(resolve => terminal.write(
    `${osc('133;A')}$ ${osc('133;B')}${command}\r\n${osc(`633;E;${command};n`)}${osc('133;C')}${output}${osc(`133;D;${exitCode}`)}${osc('133;A')}$ `, resolve));
  return { terminal, finished };
}

test('finds changed files in a finished git status block', async () => {
  const output = 'On branch main\r\nChanges not staged for commit:\r\n\t\x1b[31mmodified:   a.ts\x1b[m\r\n\tdeleted:    b.ts\r\n';
  const { terminal, finished } = await run('git status', output);
  try {
    const start = finished[0].output!.line;
    assert.deepEqual(statusLines(terminal, finished[0]), [{ line: start + 2, path: 'a.ts', end: 24 }]);
  } finally { terminal.dispose(); }
});

test('ignores other commands, failures and wrapped paths', async () => {
  for (const [command, code] of [['git status src', 0], ['git status', 1], ['cat list', 0]] as const) {
    const { terminal, finished } = await run(command, ' M a.ts\r\n', code);
    try { assert.deepEqual(statusLines(terminal, finished[0]), [], command); } finally { terminal.dispose(); }
  }
  const { terminal, finished } = await run('git status -s', ` M ${'x'.repeat(30)}.ts\r\n M ok.ts\r\n`, 0, 20);
  try { assert.deepEqual(statusLines(terminal, finished[0]).map(line => line.path), ['ok.ts']); } finally { terminal.dispose(); }
});
