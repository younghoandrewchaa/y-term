const STATUS_OPTIONS = new Set(['-s', '--short', '-b', '--branch', '-sb', '-bs', '--long']);

/** Commands whose output is `git status` in its long or short format, for the whole repository. */
export function isStatusCommand(command: string | undefined): boolean {
  if (command === undefined) return false;
  const words = command.trim().split(/[ \t]+/);
  if (words[0] !== 'git') return false;
  let index = 1;
  if (words[index] === '--no-pager') index++;
  if (words[index++] !== 'status') return false;
  return words.slice(index).filter(Boolean).every(word => STATUS_OPTIONS.has(word));
}

/** Git quotes paths with unusual characters; only plain quoting is undone, other escapes are skipped. */
function unquote(path: string): string | undefined {
  if (!path.startsWith('"')) return path;
  if (path.length < 2 || !path.endsWith('"')) return undefined;
  const inner = path.slice(1, -1);
  if (/\\[^"\\]/.test(inner)) return undefined;
  return inner.replace(/\\(["\\])/g, '$1');
}

/** The current path of a renamed entry (`old -> new`), or the path itself. */
function target(paths: string): string | undefined {
  const parts = paths.split(' -> ');
  return parts.length <= 2 ? unquote(parts[parts.length - 1]) : undefined;
}

/** The path on a `git status` line whose changes can be compared: modified, renamed, or type-changed files. */
export function parseStatusLine(text: string): string | undefined {
  const line = text.trimEnd();
  // Long format indents entries with a tab, which the terminal shows as spaces.
  const long = /^\s+(modified|renamed|typechange):\s+(\S.*)$/.exec(line);
  if (long) return target(long[2]);
  const short = /^([ MTARCDU])([ MTD]) (\S.*)$/.exec(line);
  if (short && /[MTR]/.test(short[1] + short[2])) return target(short[3]);
  return undefined;
}
