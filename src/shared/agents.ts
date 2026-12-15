/** Agents requiring attention, oldest first. Ties keep sidebar order. */
export function attentionQueue<T>(items: readonly T[], attentionAt: (item: T) => number | undefined): T[] {
  return items.filter(item => attentionAt(item) !== undefined).sort((a, b) => attentionAt(a)! - attentionAt(b)!);
}

/** The next or previous queued item, wrapping round. A resolved item steps to the ends of the queue. */
export function attentionStep<T>(queue: readonly T[], current: T | undefined, direction: 1 | -1): T | undefined {
  if (!queue.length) return;
  const index = current === undefined ? -1 : queue.indexOf(current);
  if (index === -1) return direction === 1 ? queue[0] : queue[queue.length - 1];
  return queue[(index + direction + queue.length) % queue.length];
}

const order = ['Waiting', 'Error', 'Done', 'Working', 'Idle', 'Unknown'];
export function agentPriority(status?: string): number {
  return order.indexOf(status ?? 'Unknown');
}

// Match controls at the live prompt, never a generic question in the transcript.
export function screenState(agent: string, lines: string[]): 'blocked' | 'working' | 'idle' | undefined {
  const bottom = lines.map(line => line.trim()).filter(Boolean).slice(-12);
  // Work backwards so a new activity indicator supersedes an answered prompt.
  for (let i = bottom.length - 1; i >= Math.max(0, bottom.length - 5); i--) {
    const line = bottom[i];
    const above = bottom.slice(0, i + 1).join('\n');
    switch (agent) {
      case 'Claude':
        if (/esc to interrupt/i.test(line)) return 'working';
        if (/^(?:❯\s*)?[2-5]\. No\b/i.test(line) && /^(?:❯\s*)?1\. Yes\b/im.test(above)) return 'blocked';
        if (line === '❯') return 'idle';
        break;
      case 'Codex':
        if (/esc to interrupt/i.test(line)) return 'working';
        if (/\d\. No, and tell Codex|Press enter to confirm/i.test(line) &&
            /^(?:›\s*)?1\. Yes,? proceed/im.test(above)) return 'blocked';
        if (/^›(?!\s*\d+\.)/.test(line) && /context left|for shortcuts|gpt-\d/i.test(bottom.slice(i).join('\n'))) return 'idle';
        break;
      case 'Gemini':
        if (/No,|Deny|esc to cancel/i.test(line) && /Allow execution|Apply this change|Do you want to proceed/i.test(above)
          && /Yes, allow|Allow once|Yes, once/i.test(above)) return 'blocked';
        if (/esc to cancel|esc to interrupt/i.test(line)) return 'working';
        if (/Type your message|Type a message/i.test(line)) return 'idle';
        break;
    }
  }
}
