import type { Terminal } from '@xterm/xterm';

// https://contour-terminal.org/vt-extensions/color-palette-update-notifications/
export function attachThemeReports(parser: Terminal['parser'], send: (data: string) => void) {
  let dark = false;
  let subscribed = false;
  const report = () => send(dark ? '\x1b[?997;1n' : '\x1b[?997;2n');

  parser.registerCsiHandler({ prefix: '?', final: 'n' }, params => {
    if (params.length !== 1 || params[0] !== 996) return false;
    report();
    return true;
  });
  for (const final of ['h', 'l']) {
    parser.registerCsiHandler({ prefix: '?', final }, params => {
      if (params.includes(2031)) subscribed = final === 'h';
      return false; // Let xterm process other modes in the same sequence.
    });
  }
  parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, params => {
    if (params.length !== 1 || params[0] !== 2031) return false;
    send(subscribed ? '\x1b[?2031;1$y' : '\x1b[?2031;2$y');
    return true;
  });
  parser.registerEscHandler({ final: 'c' }, () => {
    subscribed = false;
    return false;
  });
  return (nextDark: boolean) => {
    if (dark === nextDark) return;
    dark = nextDark;
    if (subscribed) report();
  };
}
