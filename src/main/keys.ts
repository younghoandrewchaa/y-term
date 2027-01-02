import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KeyList } from '../shared/terminal-protocol.ts';

/** Encryption backed by the macOS Keychain; replaced by a fake in tests. */
export interface Cipher {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

// Leave 384 KiB of the macOS launch budget for inherited variables and arguments.
const MAX_ENV_BYTES = 640 * 1024;
type Entries = Map<string, { value: string }>;

function checkSize(keys: Entries): void {
  let bytes = 0;
  for (const [name, { value }] of keys) bytes += Buffer.byteLength(name) + Buffer.byteLength(value) + 2; // = and NUL
  if (bytes > MAX_ENV_BYTES) throw new Error('Stored keys exceed 640 KiB. Shorten a value or remove a key.');
}

const MAX_KEYS = 64;
const MAX_VALUE = 8192;
// Setting these could stop the shell from starting or break Y-Term's own integration.
const RESERVED = new Set(['PATH', 'HOME', 'SHELL', 'USER', 'LOGNAME', 'PWD', 'OLDPWD', 'TMPDIR', 'SHLVL', 'IFS', 'ENV', 'BASH_ENV', 'FPATH', '_',
  'UID', 'EUID', 'GID', 'EGID', 'PPID', 'TERM', 'COLORTERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'ZDOTDIR', 'NODE_OPTIONS', 'NODE_CHANNEL_FD']);
const LOCKED = 'Y-Term could not unlock your stored keys. New tabs open without them.';

function validName(name: unknown): string {
  if (typeof name !== 'string' || name.length > 128 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error('Use letters, digits and underscores for the name, and do not start with a digit.');
  }
  if (RESERVED.has(name) || /^(ELECTRON_|DYLD_|Y_TERM_)/.test(name)) throw new Error(`${name} is reserved. Choose another name.`);
  return name;
}

/** Errors never include the value, because they can reach the screen or a log. */
function validValue(value: unknown): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) throw new Error('Enter a value.');
  if (trimmed.length > MAX_VALUE) throw new Error(`The value is longer than ${MAX_VALUE} characters.`);
  if (/[\x00-\x1f\x7f]/.test(trimmed)) throw new Error('The value must be a single line without control characters.');
  return trimmed;
}

/** Keys and tokens, held in one encrypted file and set as environment variables in new shells. */
export class KeyStore {
  private directory: string;
  private path: string;
  private cipher: Cipher;
  private keys: Entries = new Map();
  private error?: string;
  // Loads and changes run one at a time, so overlapping edits cannot lose a key.
  private queue: Promise<unknown>;

  constructor(directory: string, cipher: Cipher) {
    this.directory = directory;
    this.path = join(directory, 'keys.enc');
    this.cipher = cipher;
    this.queue = this.load();
  }

  /** Waits for the stored keys to load. Never rejects: a locked store reports `error`. */
  list(): Promise<KeyList> { return this.run(() => this.summary()); }
  /** The loaded keys; empty while the store is locked. */
  environment(): Record<string, string> { return Object.fromEntries([...this.keys].map(([name, entry]) => [name, entry.value])); }

  value(name: unknown): Promise<string> {
    return this.run(() => { this.requireKey(name); return this.keys.get(name as string)!.value; });
  }
  add(name: unknown, value: unknown): Promise<KeyList> {
    return this.change(next => {
      const key = validName(name);
      if (next.has(key)) throw new Error(`${key} is already stored. Use Replace to change it.`);
      if (next.size >= MAX_KEYS) throw new Error(`Delete a key before adding another (maximum ${MAX_KEYS}).`);
      next.set(key, { value: validValue(value) });
    });
  }
  replace(name: unknown, value: unknown): Promise<KeyList> {
    return this.change(next => { this.requireKey(name); next.set(name as string, { value: validValue(value) }); });
  }
  async remove(name: unknown, confirm: () => Promise<boolean>): Promise<KeyList> {
    const entry = await this.run(() => { this.requireKey(name); return this.keys.get(name as string)!; });
    // Keep the queue free during confirmation. Replacements always create a new entry.
    if (!await confirm()) return this.list();
    return this.change(next => {
      if (next.get(name as string) !== entry) throw new Error('This key changed. Review it and try deleting again.');
      next.delete(name as string);
    });
  }
  retry(): Promise<KeyList> {
    return this.run(async () => { if (this.error) await this.load(); return this.summary(); });
  }
  /** Discards a file that cannot be unlocked. Does nothing once the keys are readable. */
  reset(): Promise<KeyList> {
    return this.run(() => {
      if (this.error) { rmSync(this.path, { force: true }); this.error = undefined; }
      return this.summary();
    });
  }

  private summary(): KeyList {
    return { names: [...this.keys.keys()].sort(), ...(this.error ? { error: this.error } : {}) };
  }
  private requireKey(name: unknown): void {
    if (this.error) throw new Error(this.error);
    if (typeof name !== 'string' || !this.keys.has(name)) throw new Error('That key is no longer stored.');
  }
  private run<T>(task: () => T | Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }
  private async load(): Promise<void> {
    this.error = undefined;
    this.keys = new Map();
    try {
      let data: Buffer;
      try { data = readFileSync(this.path); }
      catch (error) {
        // Without a file there is nothing to unlock, so macOS never asks for Keychain access.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      const entries: [string, string][] = JSON.parse(await this.cipher.decrypt(data));
      const loaded: Entries = new Map(entries.map(([name, value]) => [validName(name), { value: validValue(value) }]));
      checkSize(loaded);
      this.keys = loaded;
    } catch { this.error = LOCKED; } // The cause can quote decrypted text, so drop it.
  }
  private change(edit: (next: Entries) => void): Promise<KeyList> {
    return this.run(async () => {
      if (this.error) throw new Error(this.error);
      const next = new Map(this.keys);
      edit(next);
      checkSize(next);
      if (next.size) await this.write(next);
      else rmSync(this.path, { force: true });
      this.keys = next;
      return this.summary();
    });
  }
  private async write(keys: Entries): Promise<void> {
    let data: Buffer;
    try {
      if (!await this.cipher.available()) throw new Error();
      data = await this.cipher.encrypt(JSON.stringify([...keys].map(([name, entry]) => [name, entry.value])));
    } catch { throw new Error('The macOS Keychain is unavailable, so nothing was saved.'); }
    mkdirSync(this.directory, { recursive: true });
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temporary, data, { mode: 0o600 });
    renameSync(temporary, this.path);
  }
}
