import { accessSync, constants, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentProcess, Dimensions, Preferences, PtyProcess } from '../shared/terminal-protocol.ts';

const execFileAsync = promisify(execFile);

/**
 * One lsof for every shell: concurrent per-tab lookups contend and outlast any
 * sensible timeout once a few tabs are open, which froze the sidebar directories.
 */
export async function shellCurrentDirectoriesAsync(pids: number[]): Promise<Map<number, string>> {
  const valid = pids.filter(pid => Number.isSafeInteger(pid) && pid > 1);
  if (!valid.length) return new Map();
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync('/usr/sbin/lsof', ['-a', '-p', valid.join(','), '-d', 'cwd', '-F0pn'], {
      encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024,
    }));
  } catch (error) {
    // lsof exits non-zero when any one shell has gone, yet still reports the rest.
    stdout = typeof (error as { stdout?: unknown }).stdout === 'string' ? (error as { stdout: string }).stdout : '';
  }
  return directoriesFromLsof(stdout);
}

/** Parses `-F0pn` output: a `p<pid>` field precedes that process's `n<path>` field. */
export function directoriesFromLsof(output: string): Map<number, string> {
  const directories = new Map<number, string>();
  let pid: number | undefined;
  for (const field of output.split(/[\0\n]/)) {
    if (field.startsWith('p')) pid = Number(field.slice(1));
    else if (field.startsWith('n') && pid !== undefined && !directories.has(pid) && usableDirectory(field.slice(1))) directories.set(pid, field.slice(1));
  }
  return directories;
}

function directoryFromLsof(output: string): string | undefined {
  const cwd = output.split('\0').find(field => field.startsWith('n'))?.slice(1);
  return cwd && usableDirectory(cwd) ? cwd : undefined;
}

/** An absolute, readable directory a shell can start in. */
export function usableDirectory(path: unknown): path is string {
  if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 || /[\x00-\x1f]/.test(path)) return false;
  try { accessSync(path, constants.R_OK | constants.X_OK); return statSync(path).isDirectory(); }
  catch { return false; }
}

/** Query the shell itself so this also works without shell integration hooks. Blocks the caller, so keep the timeout short. */
export function shellCurrentDirectory(pid: number, timeout = 1000): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
  try {
    const output = execFileSync('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-F0n'], {
      encoding: 'utf8', timeout, maxBuffer: 64 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return directoryFromLsof(output);
  } catch { return undefined; }
}

function readable(path: string): boolean {
  try { accessSync(path, constants.R_OK); return true; }
  catch { return false; }
}

export function buildShellLaunch(preferences: Preferences, size: Dimensions, inherited: NodeJS.ProcessEnv, integration?: { directory: string; nonce: string }, keys: Record<string, string> = {}) {
  try { accessSync(preferences.shell, constants.X_OK); }
  catch { throw new Error(`Cannot run shell: ${preferences.shell}. Update the shell path in Settings.`); }
  try { if (!statSync(preferences.cwd).isDirectory()) throw new Error(); accessSync(preferences.cwd, constants.R_OK | constants.X_OK); }
  catch { throw new Error(`Cannot open starting directory: ${preferences.cwd}. Update it in Settings.`); }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(inherited)) {
    if (value !== undefined && !key.startsWith('ELECTRON_') && key !== 'NODE_OPTIONS' && key !== 'NODE_CHANNEL_FD') env[key] = value;
  }
  // Stored keys replace inherited values. The user's dotfiles run later and can still override them.
  Object.assign(env, keys, { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Y-Term', TERM_PROGRAM_VERSION: '0.1.0' });
  if (integration && preferences.shellIntegration && basename(preferences.shell) === 'zsh' && readable(join(integration.directory, 'zsh/.zshenv'))) {
    if (inherited.ZDOTDIR !== undefined) env.Y_TERM_USER_ZDOTDIR = inherited.ZDOTDIR;
    Object.assign(env, { ZDOTDIR: join(integration.directory, 'zsh'), Y_TERM_SHELL_INTEGRATION_NONCE: integration.nonce });
  }
  const args = ['zsh', 'bash', 'sh', 'fish'].includes(basename(preferences.shell)) ? ['-l', '-i'] : [];
  return { file: preferences.shell, args, options: { name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd: preferences.cwd, env } };
}

export function descendantsOf(parent: number, snapshot: string): number[] {
  const children = new Map<number, number[]>();
  for (const line of snapshot.trim().split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || pid <= 1) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const result: number[] = [];
  const seen = new Set([parent]);
  const visit = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child); visit(child); result.push(child);
    }
  };
  visit(parent);
  return result;
}

const AGENTS: Record<string, string> = {
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini', 'cursor-agent': 'Cursor', opencode: 'OpenCode',
  aider: 'Aider', amp: 'Amp', copilot: 'Copilot', goose: 'Goose', crush: 'Crush', pi: 'Pi',
};
const AGENT_PACKAGES: [string, string][] = [['/@anthropic-ai/claude-code/', 'Claude'], ['/@openai/codex/', 'Codex'], ['/@google/gemini-cli/', 'Gemini']];

/** Recognise coding agents from argv, including npm installs run as `node <script>`. */
export function agentName(command: string): string | undefined {
  const [program = '', ...args] = command.trim().split(/\s+/);
  const name = (path: string) => (path.split('/').pop() ?? '').replace(/\.[cm]?js$/, '');
  if (AGENTS[name(program)]) return AGENTS[name(program)];
  if (!/^(node|bun|deno|python[\d.]*)$/.test(name(program))) return undefined;
  const script = args.find(arg => !arg.startsWith('-'));
  if (!script) return undefined;
  return AGENTS[name(script)] ?? AGENT_PACKAGES.find(([path]) => script.includes(path))?.[1];
}

/** Find an agent running anywhere below the shell, so background and nested agents also count. */
export function agentOf(parent: number, snapshot: string): string | undefined {
  return agentProcessOf(parent, snapshot)?.name;
}

/** The outermost agent below the shell, so tools an agent runs never mask the agent itself. */
export function agentProcessOf(parent: number, snapshot: string): AgentProcess | undefined {
  const commands = new Map(snapshot.trim().split('\n').map(line => {
    const [, pid, command] = /^\s*(\d+)\s+\d+\s+(.*)$/.exec(line) ?? [];
    return [Number(pid), command ?? ''] as const;
  }));
  // Descendants are listed children first, so the last agent has no agent above it.
  for (const pid of descendantsOf(parent, snapshot).reverse()) {
    const name = agentName(commands.get(pid) ?? '');
    if (name) return { name, pid };
  }
  return undefined;
}

const SPACED_SSH_OPTION = /^(proxycommand|localcommand|remotecommand|knownhostscommand|setenv|sendenv)(=|$)/i;

/** macOS ps marks the terminal's foreground process group with + in stat. */
export function foregroundSshOf(shell: number, snapshot: string): string | undefined {
  for (const line of snapshot.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const [, pid, parent, state, program, command] = match;
    if ((Number(pid) !== shell && Number(parent) !== shell) || !state.includes('+') || basename(program) !== 'ssh') continue;
    const args = command.trim().split(/\s+/);
    while (args[0]?.startsWith('-')) {
      const option = args.shift()!;
      if (option === '--') break;
      // An option argument can be attached (-p22) or occupy the next word.
      const flag = /[BbcDEeFIiJLlmOoPpQRSWw]/.exec(option);
      if (!flag) continue;
      const value = flag.index === option.length - 1 ? args.shift() : option.slice(flag.index + 1);
      // ps drops quoting, so a spaced value such as -o "ProxyCommand nc %h %p"
      // spills into later words and the destination can no longer be found.
      if (flag[0] === 'o' && SPACED_SSH_OPTION.test(value ?? '')) return 'SSH';
    }
    const destination = args[0]?.replace(/^ssh:\/\//, '').replace(/\/$/, '');
    return destination && /^[\w.@:[\]%-]{1,255}$/.test(destination) ? destination : 'SSH';
  }
  return undefined;
}

/** One process snapshot serves every tab; undefined keeps the previous state on failure. */
export async function sessionProcessesAsync() {
  try {
    const { stdout } = await execFileAsync('/bin/ps', ['-axwo', 'pid=,ppid=,stat=,args='], {
      encoding: 'utf8', timeout: 1000, maxBuffer: 16 * 1024 * 1024,
    });
    const commands = stdout.replace(/^(\s*\d+\s+\d+)\s+\S+\s+/gm, '$1 ');
    return { agent: (pid: number) => agentProcessOf(pid, commands), ssh: (pid: number) => foregroundSshOf(pid, stdout) };
  } catch { return undefined; }
}

export function terminatePty(pty: PtyProcess): void {
  // Foreground programs can use a different process group and ignore SIGHUP.
  // Closing a tab ends its processes immediately, including during app quit.
  const options = { encoding: 'utf8' as const, timeout: 1000, maxBuffer: 4 * 1024 * 1024 };
  try {
    const snapshot = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart='], options);
    const children = descendantsOf(pty.pid, snapshot);
    const identities = new Map(snapshot.trim().split('\n').map(line => {
      const [pid, , ...start] = line.trim().split(/\s+/);
      return [Number(pid), start.join(' ')] as const;
    }));
    if (children.length) {
      // Recheck identity immediately before signalling, without a timer that can
      // fire after a PID has been reused or after the application has quit.
      const current = execFileSync('/bin/ps', ['-p', children.join(','), '-o', 'pid=,lstart='], options);
      const live = new Map(current.trim().split('\n').map(line => {
        const [pid, ...start] = line.trim().split(/\s+/);
        return [Number(pid), start.join(' ')] as const;
      }));
      for (const pid of children) {
        if (!identities.get(pid) || live.get(pid) !== identities.get(pid)) continue;
        try { process.kill(pid, 'SIGKILL'); } catch { /* Child already exited. */ }
      }
    }
  } catch { /* PTY termination still works if process enumeration is unavailable. */ }
  try { pty.kill('SIGKILL'); } catch { /* Shell already exited. */ }
}
