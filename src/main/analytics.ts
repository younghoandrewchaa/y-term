/**
 * Anonymous usage counts through Aptabase (https://aptabase.com), sent from the main process only.
 * Events carry no persistent identifiers, terminal content, paths or hostnames: only the event name and the
 * system properties below. Aptabase counts users without a persistent ID.
 */
export const aptabaseAppKey = 'A-EU-5606169571';
export const aptabaseEndpoint = 'https://eu.aptabase.com/api/v0/event';
const day = 24 * 60 * 60_000;
const sessionTimeout = 60 * 60_000;

export interface SystemProps {
  locale: string;
  osName: string;
  osVersion: string;
  appVersion: string;
  engineName: string;
  engineVersion: string;
  isDebug: boolean;
  sdkVersion: string;
}
interface AnalyticsOptions {
  system: SystemProps;
  /** Read before every event, so turning it off in Settings takes effect at once. */
  enabled(): boolean;
  send(url: string, init: RequestInit): Promise<Response>;
  now?: () => number;
  random?: () => number;
}

export class Analytics {
  private options: AnalyticsOptions;
  private session = '';
  private lastEvent = -Infinity;
  private timer?: ReturnType<typeof setInterval>;

  constructor(options: AnalyticsOptions) { this.options = options; }

  /** Counts this launch, then once a day for as long as Y-Term stays open. */
  start(): void {
    void this.track('app_started');
    this.timer ??= setInterval(() => { void this.track('app_active'); }, day);
    this.timer.unref?.();
  }

  stop(): void { clearInterval(this.timer); this.timer = undefined; }

  async track(eventName: string): Promise<void> {
    if (!this.options.enabled()) return;
    const now = (this.options.now ?? Date.now)();
    if (now - this.lastEvent > sessionTimeout) this.session = this.sessionId(now);
    this.lastEvent = now;
    try {
      await this.options.send(aptabaseEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'App-Key': aptabaseAppKey },
        credentials: 'omit',
        body: JSON.stringify({ timestamp: new Date(now).toISOString(), sessionId: this.session, eventName, systemProps: this.options.system }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch { /* Usage counts must never disturb the app. */ }
  }

  // Aptabase's documented format: Unix seconds followed by eight random digits.
  private sessionId(now: number): string {
    const random = Math.floor((this.options.random ?? Math.random)() * 1e8).toString().padStart(8, '0');
    return `${Math.floor(now / 1000)}${random}`;
  }
}
