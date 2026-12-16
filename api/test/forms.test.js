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

test('the starting forms go in once, in the order they are filled in, and stay deleted', () => {
  const lib = F.normalizeForms(null);
  assert.equal(F.seedBuiltins(lib, 10000), true);
  assert.deepEqual(F.onboardingForms(lib).map(f => f.builtin), ['consultation', 'screening', 'agreement']);
  assert.ok(lib.forms.every(f => f.published && f.onboarding));
  F.deleteForm(lib, lib.forms[0].id);
  assert.equal(F.seedBuiltins(F.normalizeForms(JSON.parse(JSON.stringify(lib)))), false);
  // Edited, a starting form keeps what it is.
  const s = F.onboardingForms(lib)[1];
  assert.equal(F.saveForm(lib, { ...s, title: 'Health check' }).builtin, s.builtin);
});

test('the consultation asks first and last name; one seeded with "Full name" is upgraded once', () => {
  const lib = F.normalizeForms(null);
  F.seedBuiltins(lib);
  const ids = f => f.fields.map(x => x.id).slice(1, 4);
  assert.deepEqual(ids(F.onboardingForms(lib)[0]), ['firstName', 'lastName', 'dob']);
  assert.equal(F.splitNameField(lib), false, 'a fresh library has nothing to upgrade');
  const old = F.onboardingForms(lib)[0];
  old.fields.splice(1, 2, { id: 'name', type: 'short', label: 'Full name', required: true });
  const sent = { formId: old.id, fields: old.fields, answers: { name: 'Sam Lee' } };
  assert.equal(F.splitNameField(lib, 5), true);
  const now = F.onboardingForms(lib)[0];
  assert.deepEqual(ids(now), ['firstName', 'lastName', 'dob']);
  assert.ok(now.fields.filter(x => x.id.endsWith('Name')).every(x => x.required && x.type === 'short'));
  assert.equal(now.updated, 5);
  assert.equal(sent.fields[1].id, 'name', 'an answer already sent keeps the fields it was sent with');
  assert.equal(F.splitNameField(lib), false);
});

test('an agree field, a flag and a role are kept to their kinds', () => {
  const f = F.cleanForm({ title: 'x', fields: [
    { id: 'a', type: 'agree', label: 'I am 18 or older', required: true },
    { id: 'y', type: 'yesno', label: 'Smoke?', flag: 'risk', flagText: 'Smokes' },
    { id: 'z', type: 'yesno', label: 'Hmm', flag: 'nonsense' },
    { id: 'w', type: 'number', label: 'Weight', role: 'weight' },
    { id: 'v', type: 'short', label: 'Weight', role: 'weight' },
  ] });
  assert.deepEqual(f.fields.map(x => [x.flag, x.flagText, x.role]), [[undefined, undefined, undefined], ['risk', 'Smokes', undefined], [undefined, undefined, undefined], [undefined, undefined, 'weight'], [undefined, undefined, undefined]]);
  assert.throws(() => F.cleanAnswers(f, { a: false }), /needs an answer/);
  assert.deepEqual(F.cleanAnswers(f, { a: true, y: true }), { a: true, y: true });
});

test('onboarded: every onboarding form sent, or the old fixed forms, or none to send', () => {
  const lib = F.normalizeForms(null);
  F.seedBuiltins(lib);
  const rec = normalize({});
  assert.equal(F.isOnboarded(lib, rec), false);
  for (const f of F.onboardingForms(lib)) rec.forms.push({ formId: f.id, fields: [], answers: {}, at: 1 });
  assert.equal(F.isOnboarded(lib, rec), true);
  assert.equal(F.isOnboarded(lib, normalize({ intake: { answers: {}, at: 1 } })), true);
  assert.equal(F.isOnboarded({ forms: [] }, normalize({})), true);
});
