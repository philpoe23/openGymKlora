/* Goals in the coaching record (training.js): what a goal of each kind keeps, and who may change
   or delete one — the trainer any of her client's, a client only their own. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../training.js';

test('a lift goal: weight, reps (one by default) and its unit', () => {
  const g = T.cleanGoal({ kind: 'lift', ex: '0025', w: '100', unit: 'lb', sec: 9, km: 1 }, 'client', 1);
  assert.equal(g.by, 'client');
  assert.deepEqual([g.w, g.r, g.unit, g.sec, g.km], [100, 1, 'lb', undefined, undefined]);
});

test('reps, hold and cardio goals', () => {
  assert.equal(T.cleanGoal({ kind: 'reps', ex: 'p', r: 15.4 }, 'client').r, 15);
  assert.equal(T.cleanGoal({ kind: 'hold', ex: 'p', sec: 180 }, 'client').sec, 180);
  const c = T.cleanGoal({ kind: 'cardio', ex: 'run', km: 5, min: 25, due: '2027-03-01', note: '  parkrun ' }, 'trainer');
  assert.deepEqual([c.km, c.min, c.due, c.note], [5, 25, '2027-03-01', 'parkrun']);
  assert.equal(T.cleanGoal({ kind: 'cardio', ex: 'run', km: 10 }, 'trainer').min, undefined);
});

test('refuses a goal that is not one', () => {
  for (const g of [null, { kind: 'max', ex: 'a' }, { kind: 'lift', ex: '', w: 10 }, { kind: 'lift', ex: 'a', w: 0 },
    { kind: 'reps', ex: 'a' }, { kind: 'hold', ex: 'a', sec: -1 }, { kind: 'cardio', ex: 'a', km: 'far' }, { kind: 'cardio', ex: 'a', km: 5, min: 'x' }])
    assert.throws(() => T.cleanGoal(g, 'client'), e => e.status === 400);
});

test('a client changes and deletes only their own goals; the trainer any', () => {
  const r = T.normalize(null);
  const mine = T.setGoal(r, { kind: 'reps', ex: 'pullup', r: 10 }, 'client', 5);
  const hers = T.setGoal(r, { kind: 'lift', ex: '0025', w: 60 }, 'trainer', 6);
  assert.equal(T.clientView(r).goals.length, 2);
  assert.equal(T.setGoal(r, { ...hers, w: 40 }, 'client'), 'forbidden');
  assert.equal(T.deleteGoal(r, hers.id, 'client'), 'forbidden');
  const edited = T.setGoal(r, { ...mine, r: 12 }, 'trainer', 99);
  assert.deepEqual([edited.id, edited.by, edited.at, edited.r], [mine.id, 'client', 5, 12], 'an edit keeps who set it and when');
  assert.equal(r.goals.length, 2);
  assert.equal(T.deleteGoal(r, hers.id, 'trainer'), 'ok');
  assert.equal(T.deleteGoal(r, hers.id, 'trainer'), 'missing');
});

test('an id that is not one of theirs makes a new goal under a fresh id', () => {
  const r = T.normalize(null);
  const g = T.setGoal(r, { id: 'made-up', kind: 'reps', ex: 'a', r: 5 }, 'client');
  assert.notEqual(g.id, 'made-up');
});

test('keeps at most the limit', () => {
  const r = T.normalize(null);
  for (let i = 0; i < T.LIMITS.goals; i++) T.setGoal(r, { kind: 'reps', ex: 'a', r: 5 }, 'client');
  assert.throws(() => T.setGoal(r, { kind: 'reps', ex: 'a', r: 5 }, 'client'), e => e.status === 400);
});
