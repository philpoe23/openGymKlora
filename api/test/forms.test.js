/* Klora: the trainer's own forms (forms.js): what a form may hold, what an answer has to be, and
   how answers are kept. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../forms.js';
import { normalize } from '../training.js';

const form = (extra = {}) => F.cleanForm({
  title: '  Weekly check-in ', published: true, repeat: true, fields: [
    { id: 'h', type: 'heading', label: 'How it went' },
    { id: 'sleep', type: 'scale', label: 'Sleep', required: true },
    { id: 'kg', type: 'number', label: 'Weight', min: 30, max: 300 },
    { id: 'mood', type: 'choice', label: 'Mood', options: ['Good', 'Okay', 'Good', '', 'Rough'] },
    { id: 'days', type: 'multi', label: 'Days', options: ['Mon', 'Wed'] },
    { id: 'pain', type: 'yesno', label: 'Any pain?' },
    { type: 'nonsense', label: 'x' },
    { id: 'sleep', type: 'long', label: 'Notes' },
  ], ...extra
}, null, 1000);

test('a form is cleaned: title trimmed, unknown kinds dropped, ids unique, options deduped', () => {
  const f = form();
  assert.equal(f.title, 'Weekly check-in');
  assert.deepEqual(f.fields.map(x => x.type), ['heading', 'scale', 'number', 'choice', 'multi', 'yesno', 'long']);
  assert.equal(new Set(f.fields.map(x => x.id)).size, f.fields.length);
  assert.deepEqual(f.fields[3].options, ['Good', 'Okay', 'Rough']);
  assert.deepEqual([f.fields[1].min, f.fields[1].max], [1, 10]);
  assert.throws(() => F.cleanForm({ title: ' ' }), /title/);
});

test('answers keep to the fields and their kinds, and a required one must be there', () => {
  const f = form();
  const a = F.cleanAnswers(f, { sleep: '7', kg: '82.5', mood: 'Fine', days: ['Mon', 'Sun'], pain: false, h: 'x', extra: 1 });
  assert.deepEqual(a, { sleep: 7, kg: 82.5, days: ['Mon'], pain: false });
  assert.throws(() => F.cleanAnswers(f, { kg: 80 }), /Sleep/);
  assert.throws(() => F.cleanAnswers(f, { sleep: 5, kg: 10 }), /out of range/);
  assert.throws(() => F.cleanAnswers(f, { sleep: 11 }), /Sleep/);
});

test('a repeating form adds an answer each time; a one-off one replaces it', () => {
  const rec = normalize(null);
  const f = form();
  F.addResponse(rec, f, { sleep: 5 }, 1);
  F.addResponse(rec, f, { sleep: 6 }, 2);
  assert.equal(rec.forms.length, 2);
  const once = { ...f, id: 'once', repeat: false };
  F.addResponse(rec, once, { sleep: 1 }, 3);
  F.addResponse(rec, once, { sleep: 2 }, 4);
  assert.deepEqual(rec.forms.filter(r => r.formId === 'once').map(r => r.answers.sleep), [2]);
  // The answer keeps the fields it was given against.
  assert.equal(rec.forms[0].fields.length, f.fields.length);
  assert.equal(normalize(JSON.parse(JSON.stringify(rec))).forms.length, 3);
});

test('a client sees only published forms, with their last answer; saving keeps created', () => {
  const lib = { forms: [] };
  const a = F.saveForm(lib, { title: 'Draft one', fields: [] }, 10);
  const b = F.saveForm(lib, { title: 'Live one', published: true, fields: [] }, 11);
  const again = F.saveForm(lib, { id: b.id, title: 'Live one, renamed', published: true, fields: [] }, 20);
  assert.equal(again.created, 11);
  assert.equal(lib.forms.length, 2);
  const rec = normalize(null);
  F.addResponse(rec, again, {}, 30);
  const seen = F.clientForms(lib, rec);
  assert.deepEqual(seen.map(f => [f.title, f.last?.at]), [['Live one, renamed', 30]]);
  assert.ok(F.deleteForm(lib, a.id));
  assert.equal(F.deleteForm(lib, a.id), false);
});
