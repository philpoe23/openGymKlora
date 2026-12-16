/* The onboarding forms' rules (intake.js): what is kept of a client's answers, what has to be
   there before they are accepted, and what the APSS reads off them for the trainer. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as I from '../intake.js';

const NOW = Date.UTC(2026, 10, 29);

export const complete = (over = {}) => ({
  about: { name: 'Sam Lee', dob: '1990-06-15', sex: 'female', email: 'sam@x.test', phone: '0400 000 000' },
  emergency: { name: 'Jo Lee', phone: '0400 111 111', relationship: 'Sister' },
  stage1: [false, false, false, false, false, false],
  activity: { light: { sessions: 2, minutes: 60 }, moderate: { sessions: 1, minutes: 30 }, vigorous: { sessions: 1, minutes: 20 } },
  health: {},
  goals: { improve: 'Get stronger' },
  training: { daysPerWeek: 3, days: ['mon', 'wed', 'fri', 'funday'], length: '45-60' },
  consent: { agreed: true, adult: true, accurate: true, signature: 'Sam Lee' },
  ...over
});

test('sanitize keeps the known fields only, each as its kind', () => {
  const a = I.sanitize({ ...complete(), evil: '<script>', about: { name: '  Sam  ', dob: 'yesterday', sex: 'robot', extra: 1 },
    health: { weightKg: '72.5', heightCm: 9999, smoking: { yes: 'yes', details: 5 } } });
  assert.equal(a.evil, undefined);
  assert.deepEqual(a.about, { firstName: '', lastName: '', name: 'Sam', dob: '', sex: null, email: '', phone: '' });
  assert.equal(I.sanitize({ about: { firstName: ' Sam ', lastName: 'Lee' } }).about.name, 'Sam Lee', 'split names read as one');
  assert.equal(a.health.weightKg, 72.5);
  assert.equal(a.health.heightCm, null, 'out of range is dropped, not clamped');
  assert.deepEqual(a.health.smoking, { yes: null, details: '' }, 'only real booleans count as an answer');
  assert.deepEqual(I.sanitize(complete()).training.days, ['mon', 'wed', 'fri']);
  for (const junk of [null, 7, [], 'x']) assert.equal(I.sanitize(junk).stage1.length, 6);
});

test('a form is accepted only with the essentials, every stage 1 answer, and a signature', () => {
  assert.equal(I.missing(I.sanitize(complete())), null);
  assert.match(I.missing(I.sanitize(complete({ stage1: [false, false, null, false, false, false] }))), /yes or a no/);
  assert.match(I.missing(I.sanitize(complete({ emergency: {} }))), /emergency/);
  assert.match(I.missing(I.sanitize(complete({ consent: { agreed: true, adult: true, accurate: true } }))), /signed/);
  assert.match(I.missing(I.sanitize(complete({ consent: { agreed: true, accurate: true, signature: 'S' } }))), /agreement/);
});

test('stage 1: any yes means medical guidance first', () => {
  assert.equal(I.assess(I.sanitize(complete()), NOW).seekGuidance, false);
  const s = I.assess(I.sanitize(complete({ stage1: [false, true, false, false, false, true] })), NOW);
  assert.equal(s.seekGuidance, true);
  assert.deepEqual(s.stage1Yes, [2, 6]);
});

test('question 7: vigorous minutes count twice, 150 is the line', () => {
  const s = I.assess(I.sanitize(complete()), NOW);
  assert.equal(s.minutes, 60 + 30 + 2 * 20);
  assert.equal(s.activity, 'build');
  const t = I.assess(I.sanitize(complete({ activity: { light: { minutes: 50 }, vigorous: { minutes: 50 } } })), NOW);
  assert.equal(t.minutes, 150);
  assert.equal(t.activity, 'continue');
});

test('age counts whole years, birthday included', () => {
  assert.equal(I.ageOn('1990-11-29', NOW), 36);
  assert.equal(I.ageOn('1990-11-30', NOW), 35);
  assert.equal(I.ageOn('', NOW), null);
});

test('stage 2 risk factors follow the APSS thresholds', () => {
  const keys = over => I.assess(I.sanitize(complete(over)), NOW).risks.map(r => r.key);
  assert.deepEqual(keys({}), []);
  assert.deepEqual(keys({ about: { name: 'A', dob: '1980-01-01', sex: 'male' } }), ['age']);
  assert.deepEqual(keys({ about: { name: 'A', dob: '1980-01-01', sex: 'female' } }), [], 'women from 55');
  assert.deepEqual(keys({ health: { family: [{ relationship: 'father', age: 52 }, { relationship: 'aunt', age: 70 }] } }), ['family']);
  assert.deepEqual(keys({ health: { weightKg: 95, heightCm: 170 } }), ['bmi']);
  assert.deepEqual(keys({ health: { waistCm: 85 } }), ['waist'], 'female over 80 cm');
  assert.deepEqual(keys({ health: { bp: { yes: false, systolic: 142 } } }), ['bp']);
  assert.deepEqual(keys({ health: { cholesterol: { yes: false, hdl: 0.9 } } }), ['cholesterol']);
  assert.deepEqual(keys({ health: { glucose: { yes: false, fasting: 5.5 } } }), ['glucose']);
  assert.deepEqual(keys({ health: { smoking: { yes: true }, pregnancy: { yes: true }, musculoskeletal: { yes: true } } }),
    ['smoking', 'pregnancy', 'musculoskeletal']);
});

test('the roster summary says when, and whether there is something to read first', () => {
  assert.equal(I.intakeSummary(null), null);
  const answers = I.sanitize(complete({ stage1: [true, false, false, false, false, false], health: { smoking: { yes: true } } }));
  assert.deepEqual(I.intakeSummary({ answers, at: NOW }), { at: NOW, seekGuidance: true, risks: 1 });
});
