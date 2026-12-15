import test from 'node:test';
import assert from 'node:assert/strict';
import { attentionQueue, attentionStep, agentPriority, screenState } from '../src/shared/agents.ts';

interface Item { id: string; at?: number }
const a: Item = { id: 'a', at: 3 }, b: Item = { id: 'b' }, c: Item = { id: 'c', at: 1 }, d: Item = { id: 'd', at: 3 };
const at = (item: Item) => item.at;

test('queues blocked items oldest first, keeping sidebar order for ties', () => {
  assert.deepEqual(attentionQueue([a, b, c, d], at), [c, a, d]);
  assert.deepEqual(attentionQueue([], at), []);
});

test('steps through the queue and wraps round', () => {
  const queue = attentionQueue([a, b, c, d], at);
  assert.equal(attentionStep(queue, a, 1), d);
  assert.equal(attentionStep(queue, d, 1), c);
  assert.equal(attentionStep(queue, c, -1), d);
});

test('a resolved or missing current item steps to the ends of the queue', () => {
  const queue = attentionQueue([a, b, c, d], at);
  assert.equal(attentionStep(queue, b, 1), c);
  assert.equal(attentionStep(queue, b, -1), d);
  assert.equal(attentionStep(queue, undefined, 1), c);
  assert.equal(attentionStep([], a, 1), undefined);
});

test('priority sorting keeps unknown agents last', () => {
  assert.deepEqual(['Waiting','Error','Done','Working','Idle',undefined].map(agentPriority), [0,1,2,3,4,5]);
});

test('recognises supported live prompts without treating arbitrary questions as approvals', () => {
  assert.equal(screenState('Claude', ['❯ 1. Yes', '2. No']), 'blocked');
  assert.equal(screenState('Codex', ['› 1. Yes, proceed (y)', '2. No, and tell Codex what to do differently (esc)']), 'blocked');
  assert.equal(screenState('Gemini', ['Allow execution?', 'Yes, allow once', 'No, suggest changes']), 'blocked');
  assert.equal(screenState('Claude', ['Do you want to continue?']), undefined);
  assert.equal(screenState('Codex', ['Working (5s • esc to interrupt)']), 'working');
  assert.equal(screenState('Gemini', ['Type your message']), 'idle');
  assert.equal(screenState('Claude', ['❯ 1. Yes', '2. No', ...Array(12).fill('output')]), undefined);
});

test('new activity takes precedence over old approval controls', () => {
  assert.equal(screenState('Claude', ['❯ 1. Yes', '2. No', 'Thinking (esc to interrupt)']), 'working');
  assert.equal(screenState('Codex', ['› 1. Yes, proceed', 'Press enter to confirm', '› Try a task', '90% context left']), 'idle');
});
