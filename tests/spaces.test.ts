import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSpace, highestStatus, migrate, successor } from '../src/shared/spaces.ts';
import { loadWorkspace, saveWorkspace, validateWorkspace } from '../src/main/restore.ts';
import { validatePreferences } from '../src/main/preferences.ts';

test('old update layouts become a single Default Space with the same active tab', () => {
  const legacy = { active: 1, tabs: [{ cwd: '/tmp' }, { cwd: '/' }] };
  assert.deepEqual(migrate(legacy), { selected: 0, spaces: [{ ...defaultSpace(), ...legacy }] });
});

test('empty Spaces, duplicate names, selection and dormant conversations survive repeat launches', () => {
  const directory = mkdtempSync(join(tmpdir(), 'y-term-spaces-'));
  try {
    const snapshot = { version: '0.2.0', windows: [{
      bounds: { x: 0, y: 0, width: 800, height: 600 }, selected: 1, spaces: [
        { ...defaultSpace(), active: 1, tabs: [{}, { name: 'Review', cwd: '/tmp', resume: { agent: 'codex' as const, id: '0b6c2f0e-3d4a-4c1b-9e8f-1a2b3c4d5e6f' } }] },
        defaultSpace(),
      ],
    }] };
    saveWorkspace(directory, snapshot);
    assert.equal(statSync(join(directory, 'workspace.json')).mode & 0o777, 0o600);
    assert.deepEqual(loadWorkspace(directory), snapshot);
    assert.deepEqual(loadWorkspace(directory), snapshot);
    saveWorkspace(directory);
    assert.equal(loadWorkspace(directory), undefined);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('validate Spaces, their combined tab limit and startup preferences', () => {
  for (const invalid of [{ active: 1 }, { name: ' ' }, { icon: 'constructor' }, { colour: 'bogus' }, { tabs: [{ name: 'a\nb' }] }]) {
    assert.throws(() => validateWorkspace({ spaces: [{ ...defaultSpace(), ...invalid }], selected: 0 }));
  }
  assert.throws(() => validateWorkspace({ spaces: [], selected: 0 }));
  assert.throws(() => validateWorkspace({ spaces: [defaultSpace()], selected: 1 }));
  const full = { ...defaultSpace(), tabs: Array(17).fill({}) };
  assert.throws(() => validateWorkspace({ spaces: [full, full], selected: 0 }));
  assert.throws(() => validatePreferences({ restoreSpaces: 'false' }));
  assert.equal(validatePreferences({}).resumeAgents, true);
  assert.equal(validatePreferences({ resumeAgents: false }).resumeAgents, false);
});

test('Space activity prioritises waiting agents and hides idle status', () => {
  assert.equal(highestStatus(['Done', 'Working', 'Blocked']), 'Blocked');
  assert.equal(highestStatus(['Working', 'Done']), 'Done');
  assert.equal(highestStatus(['Idle', 'Working']), 'Working');
  assert.equal(highestStatus(['Idle', undefined]), undefined);
});

test('prefer the last visited remaining tab, then the nearest neighbour', () => {
  assert.equal(successor(['A', 'B', 'C'], ['D', 'A', 'C'], 2), 'A');
  assert.equal(successor(['A', 'B', 'C'], [], 1), 'B');
  assert.equal(successor(['A', 'B', 'C'], [], 3), 'C');
  assert.equal(successor([], [], 0), undefined);
});
