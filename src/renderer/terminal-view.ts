import { attachClipboard } from './clipboard.ts';
import { attachThemeReports } from './theme-reports.ts';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { parseOsc777, parseOsc9 } from '../shared/attention.ts';
import type { AttentionSignal } from '../shared/attention.ts';
import type { Preferences } from '../shared/terminal-protocol.ts';
import { remoteDirectory } from '../shared/remote-directory.ts';
import { TerminalSession } from './terminal-session.ts';
import { attachTerminalFileDrop } from './file-drop.ts';
import { attachTerminalImagePaste } from './image-paste.ts';
import { createFileLinkProvider } from './file-links.ts';
import { CommandTracker } from './shell-integration.ts';
import { decorateBranches } from './branch-actions.ts';
import { decorateStatus } from './status-actions.ts';
import { parseAgentStatus } from '../shared/agent-status.ts';
import type { AgentReport } from '../shared/agent-status.ts';

/** Font for Korean syllables, declared in styles.css. Load it before opening terminals: xterm caches glyph widths. */
export const HANGUL_FONT = '"Y-Term Hangul"';
export const terminalFontFamily = (family: string): string => `${family}, ${HANGUL_FONT}`;

// macOS line-editing shortcuts translated to readline control characters.
const COMMAND_KEY_INPUT: Record<string, string> = {
  Backspace: '\x15', // Ctrl+U: delete to start of line
  ArrowLeft: '\x01', // Ctrl+A: move to start of line
  ArrowRight: '\x05', // Ctrl+E: move to end of line
};

export class TerminalView {
  readonly terminal: Terminal;
  readonly commands: CommandTracker;
  readonly search = new SearchAddon();
  private fitAddon = new FitAddon();
  private session: TerminalSession;
  private observer: ResizeObserver;
  private disposed = false;
  private exited = false;
  private removeFileDrop: () => void;
  private removeClipboard: () => void;
  private removeImagePaste: () => void;
  private updateThemeReports: (dark: boolean) => void;
  private host: HTMLElement;

  constructor(host: HTMLElement, preferences: Preferences, title: (value: string) => void, status: (message: string) => void, directory: (cwd: string) => void, agent: (name?: string, pid?: number) => void, attention: (signal: AttentionSignal) => void, agentStatus: (report: AgentReport) => void, ended: () => void, remote: (destination?: string, path?: string) => void) {
    this.host = host;
    const activateFile = (event: MouseEvent, path: string) => {
      if ((event.metaKey || event.ctrlKey) && this.session.id) {
        void window.terminal.openFile(this.session.id, path).catch(error => status(String(error)));
      }
    };
    const activateLink = (event: MouseEvent, uri: string) => {
      if (/^file:/i.test(uri)) activateFile(event, uri);
      else if (event.metaKey || event.ctrlKey) void window.terminal.openLink(uri).catch(error => status(String(error)));
    };
    this.terminal = new Terminal({
      // Decorations (branch and diff buttons) are still a proposed API in xterm 5.
      cursorBlink: true, allowProposedApi: true,
      linkHandler: { activate: activateLink, allowNonHttpProtocols: true },
    });
    this.commands = new CommandTracker(this.terminal);
    this.commands.finished = block => {
      const id = this.session.id;
      if (!id) return;
      void decorateBranches(this.terminal, block, () => window.terminal.listBranches(id), (root, name) => window.terminal.deleteBranch(root, name), status);
      decorateStatus(this.terminal, block, path => window.terminal.diffFile(id, path), status);
    };
    this.updateThemeReports = attachThemeReports(this.terminal.parser, data => {
      if (this.session.id) window.terminal.write(this.session.id, data);
    });
    this.apply(preferences);
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.loadAddon(this.search);
    this.terminal.loadAddon(new WebLinksAddon(activateLink));
    this.terminal.registerLinkProvider(createFileLinkProvider(this.terminal, activateFile));
    this.terminal.open(host);
    this.removeClipboard = attachClipboard(this.terminal, host, status);
    let destination: string | undefined;
    let pendingDirectory: ReturnType<typeof remoteDirectory>;
    let hostBeforeCommand: string | undefined;
    let submitted = false;
    this.terminal.parser.registerOscHandler(7, data => {
      const report = remoteDirectory(data);
      if (report && !this.exited) {
        if (destination) remote(destination, report.path);
        else pendingDirectory = report;
      }
      return true;
    });
    this.session = new TerminalSession(window.terminal, {
      write: (data, processed) => this.terminal.write(data, processed),
      exited: message => { this.exited = true; this.terminal.options.disableStdin = true; ended(); status(message); },
      ssh: next => {
        destination = next;
        const host = next?.split('@').pop()?.toLowerCase();
        // The first remote prompt can arrive before the next process poll. Its
        // hostname may differ from the SSH config alias the user typed.
        const reportedHost = pendingDirectory?.host.toLowerCase();
        const earlyPath = reportedHost === host || (submitted && reportedHost !== hostBeforeCommand)
          ? pendingDirectory?.path : undefined;
        pendingDirectory = undefined;
        submitted = false;
        remote(next, earlyPath);
      },
      directory,
      agent,
      integration: nonce => { this.commands.nonce = nonce; },
    });
    const canPaste = () => !!this.session.id && !this.exited && !this.disposed && host.isConnected
      && !host.closest('[hidden]') && !document.querySelector('dialog[open]');
    this.removeImagePaste = attachTerminalImagePaste(host, {
      canPaste,
      input: data => this.terminal.input(data),
    });
    this.removeFileDrop = attachTerminalFileDrop(host, {
      canPaste,
      getPathForFile: file => window.terminal.getPathForFile(file),
      paste: text => this.terminal.paste(text),
      focus: () => this.terminal.focus(),
      report: status,
    });
    this.terminal.onData(data => {
      if (!destination && /[\r\n]/.test(data)) {
        hostBeforeCommand = pendingDirectory?.host.toLowerCase();
        pendingDirectory = undefined;
        submitted = true;
      }
      if (this.session.id) window.terminal.write(this.session.id, data);
    });
    this.terminal.attachCustomKeyEventHandler(event => {
      const commandInput = event.metaKey && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.isComposing
        ? COMMAND_KEY_INPUT[event.key]
        : undefined;
      if (commandInput) {
        if (event.type === 'keydown') {
          event.preventDefault();
          this.terminal.input(commandInput);
        }
        return false;
      }
      if (event.metaKey && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.isComposing && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        if (event.type === 'keydown') {
          event.preventDefault();
          const top = this.terminal.buffer.active.viewportY;
          const target = event.key === 'ArrowUp' ? this.commands.promptAbove(top) : this.commands.promptBelow(top);
          if (target !== undefined) this.terminal.scrollToLine(target);
          else if (event.key === 'ArrowDown' && this.commands.blocks.length) this.terminal.scrollToBottom();
        }
        return false;
      }
      if (event.key !== 'Enter' || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return true;
      if (event.type === 'keydown') {
        event.preventDefault();
        // CSI u preserves Shift so terminal agents can insert a newline.
        this.terminal.input('\x1b[13;2u');
      }
      return false;
    });
    this.terminal.onBinary(data => { if (this.session.id) window.terminal.write(this.session.id, data, true); });
    this.terminal.onResize(({ cols, rows }) => {
      this.session.resize(cols, rows);
    });
    this.terminal.onTitleChange(value => title(value.slice(0, 160)));
    // Agents such as Claude Code and Codex ring the bell or post a notification when waiting for input.
    this.terminal.onBell(() => attention({}));
    this.terminal.parser.registerOscHandler(9, data => { const signal = parseOsc9(data); if (signal) attention(signal); return true; });
    this.terminal.parser.registerOscHandler(777, data => { const signal = parseOsc777(data); if (signal) attention(signal); return true; });
    this.terminal.parser.registerOscHandler(7501, data => {
      if (this.disposed || this.exited) return true;
      if (data === '?') {
        // A fixed capability response is the only status data written back.
        if (this.session.id) window.terminal.write(this.session.id, '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\');
      } else {
        const report = parseAgentStatus(data);
        if (report) agentStatus(report);
      }
      return true;
    });
    this.terminal.parser.registerEscHandler({ final: 'c' }, () => {
      if (!this.disposed) agentStatus({ state: 'clear', id: '' });
      return false; // Let xterm perform its normal full terminal reset too.
    });
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(host);
  }
  get sessionId(): string | undefined { return this.session.id; }
  async start(sourceId?: string, cwd?: string): Promise<void> {
    await document.fonts.ready;
    if (this.disposed) return;
    this.fit();
    await this.session.start({ cols: this.terminal.cols, rows: this.terminal.rows }, sourceId, cwd);
    if (!this.disposed) this.host.closest('[role=tabpanel]')?.setAttribute('data-ready', 'true');
  }
  fit(): void {
    if (this.disposed || !this.host.clientWidth || !this.host.clientHeight) return;
    const size = this.fitAddon.proposeDimensions();
    if (size && Number.isFinite(size.cols) && Number.isFinite(size.rows)) {
      this.terminal.resize(Math.max(2, Math.min(1000, size.cols)), Math.max(1, Math.min(500, size.rows)));
    }
  }
  focus(): void { this.fit(); this.terminal.focus(); }
  apply(preferences: Preferences): void {
    this.terminal.options.fontFamily = terminalFontFamily(preferences.fontFamily);
    this.terminal.options.fontSize = preferences.fontSize;
    this.terminal.options.scrollback = preferences.scrollback;
    this.terminal.options.theme = preferences.theme === 'dark'
      ? {
        background: '#101216', foreground: '#dcdfe5', cursor: '#7aa2ff', cursorAccent: '#101216',
        selectionBackground: '#7aa2ff40', selectionInactiveBackground: '#7aa2ff26',
        black: '#171a20', red: '#f28b91', green: '#3dd68c', yellow: '#e8c47f',
        blue: '#8fb8ff', magenta: '#d3a6ff', cyan: '#80d4d0', white: '#dcdfe5',
        brightBlack: '#7c8290', brightRed: '#ffa3a8', brightGreen: '#72e4ad', brightYellow: '#f5d99c',
        brightBlue: '#b4ceff', brightMagenta: '#e2c3ff', brightCyan: '#a3e8e4', brightWhite: '#eef0f3',
      }
      : {
        background: '#faf9f6', foreground: '#23262b', cursor: '#4269c2', cursorAccent: '#faf9f6',
        selectionBackground: '#4269c230', selectionInactiveBackground: '#4269c21c',
        black: '#23262b', red: '#b53847', green: '#237a51', yellow: '#896017',
        blue: '#3564b4', magenta: '#8b4bb0', cyan: '#247775', white: '#59616b',
        brightBlack: '#6e7480', brightRed: '#c44050', brightGreen: '#278658', brightYellow: '#95691c',
        brightBlue: '#4269c2', brightMagenta: '#9658bb', brightCyan: '#2d8583', brightWhite: '#23262b',
      };
    this.updateThemeReports(preferences.theme === 'dark');
  }
  async close(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.removeFileDrop();
    this.removeClipboard();
    this.removeImagePaste();
    this.observer.disconnect();
    this.commands.dispose();
    this.terminal.dispose();
    await this.session.close();
  }
}
