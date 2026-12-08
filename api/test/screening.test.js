/* Klora: the APSS read-out from a client's answers to the trainer's forms (screening.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screen, ageOn } from '../screening.js';
import { SCREENING, CONSULTATION } from '../form-templates.js';

const NOW = Date.UTC(2026, 11, 8);
const resp = (form, answers, at = 1) => ({ formId: form.builtin, fields: form.fields, answers, at });
const no = Object.fromEntries(['s1', 's2', 's3', 's4', 's5', 's6'].map(k => [k, false]));

test('nothing to read without a screening question', () => {
  assert.equal(screen([{ formId: 'x', fields: [{ id: 'q', type: 'long', label: 'Q' }], answers: { q: 'hi' }, at: 1 }], NOW), null);
  assert.equal(screen([], NOW), null);
});

test('stage 1 clear, the weighted minutes, no risk factors', () => {
  const s = screen([resp(SCREENING, { ...no, minLight: 60, minModerate: 30, minVigorous: 40 })], NOW);
  assert.deepEqual([s.seekGuidance, s.minutes, s.activity, s.risks], [false, 170, 'continue', []]);
});

test('a yes to stage 1, and the stage 2 risks from answers across forms', () => {
  const s = screen([
    resp(CONSULTATION, { dob: '1960-06-01', sex: 'Female' }, 1),
    resp(SCREENING, { ...no, s1: true, weight: 95, height: 170, waist: 90, systolic: 150, cholesterol: true, hdl: 0.8, fasting: 6 }, 2),
  ], NOW);
  assert.equal(s.seekGuidance, true);
  assert.deepEqual(s.clearance, ['Heart condition or stroke']);
  assert.deepEqual(s.risks.map(r => r.text), ['Age 66', 'BMI 32.9', 'Waist 90 cm', 'High cholesterol / blood lipids', 'High blood pressure', 'High blood sugar']);
  assert.equal(s.minutes, null);
  assert.equal(s.at, 2);
});

test('a question the trainer rewrote or added still counts, by what it is marked as', () => {
  const fields = [{ id: 'mine', type: 'yesno', label: 'Do you get migraines when lifting?', flag: 'risk', flagText: 'Migraines' },
    { id: 'gate', type: 'yesno', label: 'Any recent surgery?', flag: 'clearance' }]
  const s = screen([{ formId: 'f', fields, answers: { mine: true, gate: true }, at: 1 }], NOW);
  assert.deepEqual([s.clearance, s.risks.map(r => r.text)], [['Any recent surgery?'], ['Migraines']]);
});

test('only the latest answer to a form counts', () => {
  const s = screen([resp(SCREENING, { ...no, s2: true }, 1), resp(SCREENING, no, 2)], NOW);
  assert.equal(s.seekGuidance, false);
  assert.equal(ageOn('2000-12-09', NOW), 25);
});
