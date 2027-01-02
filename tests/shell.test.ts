import test from 'node:test';
import { remoteDirectory } from '../src/shared/remote-directory.ts';
import assert from 'node:assert/strict';
import { foregroundSshOf, agentName, agentOf, agentProcessOf, buildShellLaunch, descendantsOf, directoriesFromLsof, shellCurrentDirectoriesAsync, shellCurrentDirectory, usableDirectory } from '../src/main/shell.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { defaultPreferences } from '../src/main/preferences.ts';

test('reads the live working directory from a local process and ignores invalid processes', () => {
  // A generous timeout keeps this about lsof parsing, not machine load.
  assert.equal(shellCurrentDirectory(process.pid, 10_000), realpathSync(process.cwd()));
  for (const pid of [0, -1, 1.5, NaN, 2147483647]) assert.equal(shellCurrentDirectory(pid), undefined);
});

test('reads every live working directory in one lookup, keeping the rest when a process has gone', async () => {
  const cwd = realpathSync(process.cwd());
  assert.deepEqual(await shellCurrentDirectoriesAsync([process.pid, 2147483647, 0, 1.5]), new Map([[process.pid, cwd]]));
  assert.deepEqual(await shellCurrentDirectoriesAsync([]), new Map());
});

test('parses lsof process and name fields, ignoring unusable directories', () => {
  const tmp = realpathSync(tmpdir());
  const output = `p10\0\nfcwd\0n${tmp}\0\np20\0\nfcwd\0n/no/such/directory\0\np30\0\nfcwd\0n/\0\n`;
  assert.deepEqual(directoriesFromLsof(output), new Map([[10, tmp], [30, '/']]));
});

test('starts the configured login shell at home with a terminal environment', () => {
  const launch = buildShellLaunch({ ...defaultPreferences(), shell: '/bin/zsh', cwd: '/private/tmp' }, { cols: 90, rows: 30 }, {
    PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', HELLO: 'world',
  });
  assert.equal(launch.file, '/bin/zsh');
  assert.deepEqual(launch.args, ['-l', '-i']);
  assert.equal(launch.options.cwd, '/private/tmp');
  assert.equal(launch.options.env.TERM, 'xterm-256color');
  assert.equal(launch.options.env.COLORTERM, 'truecolor');
  assert.equal(launch.options.env.HELLO, 'world');
  assert.equal(launch.options.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(launch.options.env.NODE_OPTIONS, undefined);
});

test('rejects a missing shell or a file used as the starting directory', () => {
  assert.throws(() => buildShellLaunch({ ...defaultPreferences(), shell: '/does/not/exist' }, { cols: 80, rows: 24 }, {}), /shell/i);
  assert.throws(() => buildShellLaunch({ ...defaultPreferences(), cwd: '/bin/sh' }, { cols: 80, rows: 24 }, {}), /directory/i);
});

test('selects descendants for cleanup without including unrelated processes', () => {
  assert.deepEqual(descendantsOf(10, '10 1\n11 10\n12 11\n13 1\n14 10\n'), [12, 11, 14]);
});

test('forcefully ends owned children before the shell, skipping reused process IDs', async () => {
  const childProcess = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  const { mock } = await import('node:test');
  const { terminatePty } = await import('../src/main/shell.ts');
  const killed: unknown[][] = [];
  const exec = mock.method(childProcess.default, 'execFileSync', (_file: string, args: string[]) => {
    if (args[0] === '-axo') return '10 1 Mon Oct 12 10:00:00 2026\n11 10 Mon Oct 12 10:01:00 2026\n12 10 Mon Oct 12 10:02:00 2026\n';
    return '11 Mon Oct 12 10:01:00 2026\n12 Mon Oct 12 11:00:00 2026\n';
  });
  const kill = mock.method(process, 'kill', (pid: number, signal: string) => { killed.push([pid, signal]); return true; });
  syncBuiltinESMExports();
  try {
    terminatePty({ pid: 10, kill: (signal?: string) => { killed.push(['shell', signal]); } } as import('../src/shared/terminal-protocol.ts').PtyProcess);
    assert.deepEqual(killed, [[11, 'SIGKILL'], ['shell', 'SIGKILL']]);
  } finally { exec.mock.restore(); kill.mock.restore(); syncBuiltinESMExports(); }
});

test('recognises coding agents from native binaries and interpreter scripts', () => {
  assert.equal(agentName('claude --resume'), 'Claude');
  assert.equal(agentName('/opt/homebrew/bin/codex exec'), 'Codex');
  assert.equal(agentName('node --no-warnings /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js'), 'Claude');
  assert.equal(agentName('node /usr/local/bin/gemini'), 'Gemini');
  assert.equal(agentName('python3.12 /Users/me/.local/bin/aider --model x'), 'Aider');
  for (const command of ['vim claude.md', 'node server.js', '-zsh', 'git commit -m codex', '']) assert.equal(agentName(command), undefined);
});

test('finds an agent below the shell but not in unrelated processes', () => {
  const snapshot = '10 1 -zsh\n11 10 claude\n12 11 node /tmp/x.js\n20 1 -zsh\n21 20 vim\n30 1 codex\n';
  assert.equal(agentOf(10, snapshot), 'Claude');
  assert.equal(agentOf(20, snapshot), undefined);
  const nested = '10 1 -zsh\n11 10 claude\n12 11 /bin/zsh -c codex\n13 12 codex\n';
  assert.deepEqual(agentProcessOf(10, nested), { name: 'Claude', pid: 11 }, 'the outermost agent wins');
});

test('accepts only absolute, readable directories', () => {
  assert.equal(usableDirectory(tmpdir()), true);
  for (const value of ['relative', '/definitely/missing', '/etc/hosts', `${tmpdir()}\n`, 42, undefined]) assert.equal(usableDirectory(value), false, String(value));
});

function integrationDirectory(withScripts: boolean) {
  const directory = mkdtempSync(join(tmpdir(), 'y-term-integration-'));
  if (withScripts) { mkdirSync(join(directory, 'zsh')); writeFileSync(join(directory, 'zsh/.zshenv'), ''); }
  return directory;
}

test("injects zsh integration with the user's ZDOTDIR preserved", () => {
  const directory = integrationDirectory(true);
  const preferences = { ...defaultPreferences(), shell: '/bin/zsh', cwd: '/private/tmp' };
  const size = { cols: 90, rows: 30 };
  const { env } = buildShellLaunch(preferences, size, { PATH: '/usr/bin', ZDOTDIR: '/u/zdot' }, { directory, nonce: 'n' }).options;
  assert.equal(env.ZDOTDIR, join(directory, 'zsh'));
  assert.equal(env.Y_TERM_USER_ZDOTDIR, '/u/zdot');
  assert.equal(env.Y_TERM_SHELL_INTEGRATION_NONCE, 'n');
  const plain = buildShellLaunch(preferences, size, { PATH: '/usr/bin' }, { directory, nonce: 'n' }).options.env;
  assert.equal(plain.Y_TERM_USER_ZDOTDIR, undefined);
  assert.equal(plain.ZDOTDIR, join(directory, 'zsh'));
});

test('skips integration when the scripts are missing', () => {
  const { env } = buildShellLaunch({ ...defaultPreferences(), shell: '/bin/zsh', cwd: '/private/tmp' }, { cols: 90, rows: 30 }, { ZDOTDIR: '/u/zdot' }, { directory: integrationDirectory(false), nonce: 'n' }).options;
  assert.equal(env.ZDOTDIR, '/u/zdot');
  assert.equal(env.Y_TERM_USER_ZDOTDIR, undefined);
  assert.equal(env.Y_TERM_SHELL_INTEGRATION_NONCE, undefined);
});

test('skips integration when disabled or for other shells', () => {
  const integration = { directory: integrationDirectory(true), nonce: 'n' };
  const size = { cols: 90, rows: 30 };
  for (const preferences of [{ ...defaultPreferences(), shell: '/bin/zsh', cwd: '/private/tmp', shellIntegration: false }, { ...defaultPreferences(), shell: '/bin/bash', cwd: '/private/tmp' }]) {
    const { env } = buildShellLaunch(preferences, size, { ZDOTDIR: '/u/zdot' }, integration).options;
    assert.equal(env.ZDOTDIR, '/u/zdot');
    assert.equal(env.Y_TERM_USER_ZDOTDIR, undefined);
    assert.equal(env.Y_TERM_SHELL_INTEGRATION_NONCE, undefined);
  }
});

test('identifies the foreground SSH destination without exposing the remote command', () => {
  const snapshot = '10 1 Ss zsh\n20 10 S ssh background\n30 10 S+ /usr/bin/ssh -p 2222 -J gateway user@build uptime';
  assert.equal(foregroundSshOf(10, snapshot), 'user@build');
  assert.equal(foregroundSshOf(20, snapshot), undefined);
  assert.equal(foregroundSshOf(10, '10 1 S+ ssh -- build'), 'build');
  assert.equal(foregroundSshOf(10, '10 1 Ss zsh\n30 10 S+ git fetch\n31 30 S+ ssh git@host'), undefined);
});

test('falls back to a generic SSH label when a spaced -o value hides the destination', () => {
  assert.equal(foregroundSshOf(10, '30 10 S+ ssh -o ProxyCommand=nc %h %p build'), 'SSH');
  assert.equal(foregroundSshOf(10, '30 10 S+ ssh -oRemoteCommand tmux attach build'), 'SSH');
  assert.equal(foregroundSshOf(10, '30 10 S+ ssh -o User=deploy -vp 22 build'), 'build');
  assert.equal(foregroundSshOf(10, '30 10 S+    ssh -oPort=22 build'), 'build');
});

test('decodes remote directory reports for display and rejects malformed paths', () => {
  assert.deepEqual(remoteDirectory('file://build/srv/release%20one'), { host: 'build', path: '/srv/release one' });
  assert.deepEqual(remoteDirectory('file:///'), { host: '', path: '/' });
  for (const value of ['file://build', 'https://build/file', 'file://build/%00', 'file://build/%xx', 'file://build/%E2%80%AEevil']) {
    assert.equal(remoteDirectory(value), undefined);
  }
});

test('adds stored keys over inherited values but never over the terminal environment', () => {
  const launch = buildShellLaunch({ ...defaultPreferences(), shell: '/bin/zsh', cwd: '/private/tmp' }, { cols: 90, rows: 30 },
    { NPM_TOKEN: 'inherited', HELLO: 'world' }, undefined, { NPM_TOKEN: 'stored', TERM: 'dumb' });
  assert.equal(launch.options.env.NPM_TOKEN, 'stored');
  assert.equal(launch.options.env.HELLO, 'world');
  assert.equal(launch.options.env.TERM, 'xterm-256color');
});
