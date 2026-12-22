import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeOsc52 } from '../src/renderer/clipboard.ts';

test('OSC 52 accepts UTF-8 clipboard writes only', () => {
  const text = 'sudo\n한글';
  for (const target of ['', 'c']) assert.equal(decodeOsc52(target + ';' + Buffer.from(text).toString('base64')), text);
  for (const data of ['c;?', 'c;', 'p;YWJj', 'c;AA==', 'c;/w==', 'c;A', 'c;!!!', 'c;' + 'A'.repeat(1400004)]) {
    assert.equal(decodeOsc52(data), undefined);
  }
});
