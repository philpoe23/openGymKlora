/* Klora: the trainer's own forms. She builds them (a title, a few words, and fields of a handful
 * of kinds), publishes them, and her clients fill them in on the phone app. The library is one
 * file for the instance, `forms.json`; an answered form goes into the client's coaching record
 * (training.js, `rec.forms`), with a copy of the fields as they were when it was sent, so editing
 * a form later never changes what an old answer means and an export still reads it right.
 *
 * Field kinds:
 *   short   one line of text          long    a paragraph
 *   number  a number (min/max)        date    YYYY-MM-DD
 *   choice  one of `options`          multi   any of `options`
 *   yesno   true / false              scale   a whole number min..max (1..10 by default)
 *   heading a section title (with `help` as its text, paragraphs split by a blank line); no answer
 *   agree   a statement to tick ("I am 18 or older"): true when ticked; required = must be ticked
 *
 * A yes/no can be marked `flag: 'clearance' | 'risk'` (with `flagText`), and a number, date or
 * choice given a `role`, for the screening read-out (screening.js).
 *
 * A form marked `onboarding` is part of sign-up: a new client fills in every published one, in
 * order (oldest first), before the app opens; once they have, they are `onboarded` and a form
 * made onboarding later is just one more form to fill in. The three onboarding forms every
 * instance starts with (form-templates.js) are put in once (`seedBuiltins`) and are then the
 * trainer's to edit like any other. The old fixed onboarding (intake.js) still counts: a client
 * who sent it is onboarded.
 *
 * Everything here but `createFormStore` is pure.
 */
import crypto from 'node:crypto';
import { cut } from './records.js';
import { ROLES, FLAGS, screen } from './screening.js';
import { BUILTIN_FORMS, CONSULTATION } from './form-templates.js';

export const FIELD_TYPES = ['short', 'long', 'number', 'date', 'choice', 'multi', 'yesno', 'scale', 'heading', 'agree'];
export const FORM_LIMITS = {
  forms: 100, fields: 100, options: 60, titleChars: 120, descriptionChars: 1000,
  labelChars: 300, helpChars: 4000, flagChars: 80, optionChars: 120, answerChars: 5000, responses: 300
};

const newId = () => crypto.randomBytes(6).toString('base64url');
const str = v => (typeof v === 'string' ? v : '');
const clip = (v, n) => cut(str(v).trim(), n);
const list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)) : []);
const bad = msg => Object.assign(new Error(msg), { status: 400, input: true });
const num = v => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const safeId = v => str(v).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);

/** One field as sent, cleaned; null for one that cannot be a field. */
export function cleanField(raw, taken = new Set()) {
  const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!f || !FIELD_TYPES.includes(f.type)) return null;
  let fid = safeId(f.id);
  if (!fid || taken.has(fid)) fid = newId();
  taken.add(fid);
  const out = { id: fid, type: f.type, label: clip(f.label, FORM_LIMITS.labelChars) };
  const help = clip(f.help, FORM_LIMITS.helpChars);
  if (help) out.help = help;
  if (f.type === 'heading') return out.label || help ? out : null;
  if (f.required === true) out.required = true;
  if (f.type === 'yesno' && FLAGS.includes(f.flag)) {
    out.flag = f.flag;
    const ft = clip(f.flagText, FORM_LIMITS.flagChars);
    if (ft) out.flagText = ft;
  }
  if (ROLES[f.type]?.includes(f.role)) out.role = f.role;
  if (f.type === 'choice' || f.type === 'multi') {
    const seen = new Set();
    out.options = (Array.isArray(f.options) ? f.options : [])
      .map(o => clip(o, FORM_LIMITS.optionChars)).filter(o => o && !seen.has(o) && seen.add(o)).slice(0, FORM_LIMITS.options);
  }
  if (f.type === 'number') {
    const min = num(f.min), max = num(f.max);
    if (min != null) out.min = min;
    if (max != null && (min == null || max >= min)) out.max = max;
  }
  if (f.type === 'scale') {
    const min = Math.round(num(f.min) ?? 1), max = Math.round(num(f.max) ?? 10);
    out.min = Math.max(0, Math.min(min, 10));
    out.max = Math.max(out.min + 1, Math.min(max, 10));
  }
  return out;
}

/** A form as sent, cleaned; throws a 400 with no title. `had` keeps its created time. */
export function cleanForm(raw, had = null, now = Date.now()) {
  const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const title = clip(f.title, FORM_LIMITS.titleChars);
  if (!title) throw bad('give the form a title');
  const taken = new Set();
  const fields = (Array.isArray(f.fields) ? f.fields : []).slice(0, FORM_LIMITS.fields).map(x => cleanField(x, taken)).filter(Boolean);
  return {
    id: had?.id || safeId(f.id) || newId(),
    title,
    description: clip(f.description, FORM_LIMITS.descriptionChars),
    fields,
    // A draft until published: clients see only published forms.
    published: f.published === true,
    // Once (a consultation: one answer, which they can update) or again and again (a check-in).
    repeat: f.repeat === true,
    // Part of sign-up: filled in before the app opens.
    onboarding: f.onboarding === true,
    ...(had?.builtin ? { builtin: had.builtin } : {}),
    created: had?.created || now,
    updated: now
  };
}

export function normalizeForms(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return { forms: list(r.forms).filter(f => typeof f.id === 'string' && Array.isArray(f.fields)), seeded: r.seeded === true };
}

/** Puts the onboarding forms every instance starts with into the library, once: deleted later,
 *  they stay deleted. True when it changed the library. */
export function seedBuiltins(lib, now = Date.now()) {
  if (lib.seeded) return false;
  lib.seeded = true;
  const have = new Set(lib.forms.map(f => f.builtin).filter(Boolean));
  // Oldest first is the order they are filled in, so each is a moment older than the next.
  const add = BUILTIN_FORMS.filter(t => !have.has(t.builtin)).map((t, i) => ({
    ...cleanForm({ ...t, published: true, onboarding: true }, null, now - (BUILTIN_FORMS.length - i)),
    builtin: t.builtin
  }));
  lib.forms = [...lib.forms, ...add.reverse()];
  return true;
}

/** The consultation seeded before its one "Full name" became first and last name gets the two in
 *  its place. Answers already sent keep the fields they were sent with. True when it changed. */
export function splitNameField(lib, now = Date.now()) {
  let changed = false;
  const parts = CONSULTATION.fields.filter(f => f.id === 'firstName' || f.id === 'lastName');
  lib.forms = lib.forms.map(f => {
    const at = f.builtin === 'consultation' ? f.fields.findIndex(x => x.id === 'name' && x.type === 'short') : -1;
    if (at < 0 || f.fields.some(x => x.id === 'firstName' || x.id === 'lastName')) return f;
    changed = true;
    return { ...f, fields: [...f.fields.slice(0, at), ...parts.map(x => ({ ...x })), ...f.fields.slice(at + 1)], updated: now };
  });
  return changed;
}

/** The published onboarding forms, in the order they are filled in. */
export const onboardingForms = lib => lib.forms.filter(f => f.published && f.onboarding).sort((a, b) => a.created - b.created);

/** Whether a client has finished onboarding: marked so, sent the old fixed forms, or answered
 *  every onboarding form there is (none at all counts). */
export function isOnboarded(lib, rec) {
  if (rec.onboarded || rec.intake) return true;
  return onboardingForms(lib).every(f => rec.forms.some(r => r.formId === f.id));
}

/** Create or replace one form by id; a new one goes to the top. */
export function saveForm(lib, raw, now = Date.now()) {
  const had = lib.forms.find(f => f.id === safeId(raw?.id)) || null;
  if (!had && lib.forms.length >= FORM_LIMITS.forms) throw bad('that is as many forms as the library holds');
  const form = cleanForm(raw, had, now);
  lib.forms = had ? lib.forms.map(f => (f === had ? form : f)) : [form, ...lib.forms];
  return form;
}

export function deleteForm(lib, formId) {
  const before = lib.forms.length;
  lib.forms = lib.forms.filter(f => f.id !== formId);
  return lib.forms.length !== before;
}

/** One answer for a field, cleaned to its kind; undefined when there is none. */
function cleanAnswer(field, v) {
  if (v == null || v === '') return undefined;
  switch (field.type) {
    case 'short': case 'long': { const s = clip(v, FORM_LIMITS.answerChars); return s || undefined; }
    case 'number': {
      const n = num(v);
      if (n == null) return undefined;
      if ((field.min != null && n < field.min) || (field.max != null && n > field.max)) throw bad(`“${field.label}” is out of range`);
      return n;
    }
    case 'date': return DAY.test(str(v)) ? v : undefined;
    case 'choice': return field.options.includes(str(v)) ? v : undefined;
    case 'multi': { const pick = (Array.isArray(v) ? v : []).filter(o => field.options.includes(o)); return pick.length ? [...new Set(pick)] : undefined; }
    case 'yesno': return v === true || v === false ? v : undefined;
    case 'scale': { const n = Math.round(num(v)); return Number.isFinite(n) && n >= field.min && n <= field.max ? n : undefined; }
    case 'agree': return v === true ? true : undefined;
    default: return undefined;
  }
}

/** The answers a client sent, kept to the form's fields and their kinds; throws a 400 naming the
 *  first required field left empty. */
export function cleanAnswers(form, raw) {
  const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const field of form.fields) {
    if (field.type === 'heading') continue;
    const v = cleanAnswer(field, a[field.id]);
    if (v === undefined) { if (field.required) throw bad(`“${field.label || 'A required question'}” needs an answer`); continue; }
    out[field.id] = v;
  }
  return out;
}

/** Keeps one answered form in the client's record. A form answered once replaces their earlier
 *  answer to it; a repeating one adds another. */
export function addResponse(rec, form, answers, now = Date.now()) {
  const response = { id: newId(), formId: form.id, title: form.title, fields: form.fields, answers, at: now };
  const kept = form.repeat ? rec.forms : rec.forms.filter(r => r.formId !== form.id);
  rec.forms = [...kept, response].slice(-FORM_LIMITS.responses);
  return response;
}

/** What a client sees: the published forms, the onboarding ones first in the order they are
 *  filled in, each with when they last answered it. */
export function clientForms(lib, rec) {
  const first = onboardingForms(lib);
  return [...first, ...lib.forms.filter(f => f.published && !f.onboarding)].map(f => {
    const mine = rec.forms.filter(r => r.formId === f.id);
    const last = mine[mine.length - 1] || null;
    return { id: f.id, title: f.title, description: f.description, fields: f.fields, repeat: f.repeat, updated: f.updated,
      onboarding: !!f.onboarding, ...(f.builtin ? { builtin: f.builtin } : {}),
      last: last ? { id: last.id, at: last.at, answers: last.answers } : null };
  });
}

/** What the client is told after sending a form that holds screening questions: whether to see a
 *  doctor first, and their weighted minutes; null when their answers hold none. */
export function clientScreening(rec, now = Date.now()) {
  const s = screen(rec.forms, now);
  return s ? { seekGuidance: s.seekGuidance, minutes: s.minutes } : null;
}

/** A library row for the trainer: the form and how many answers it has had. */
export const formSummary = (f, responses = 0) => ({ ...f, responses });

/** The form library in `storage` (storage.js). */
export function createFormStore(storage) {
  const key = 'forms.json';
  return {
    read() {
      try { return normalizeForms(JSON.parse(storage.read(key))); }
      catch { return normalizeForms(null); }
    },
    save(lib) { storage.write(key, JSON.stringify(lib)); },
    /** The library, with the starting forms put in the first time. */
    load() {
      const lib = this.read();
      if (seedBuiltins(lib) | splitNameField(lib)) this.save(lib);   // `|`: both run
      return lib;
    }
  };
}
