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
 *   heading a section title (with `help` as its text); holds no answer
 *
 * The onboarding forms (intake.js) are separate and stay as they are: the APSS screening reads
 * its answers by name to work out the read-out.
 *
 * Everything here but `createFormStore` is pure.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const FIELD_TYPES = ['short', 'long', 'number', 'date', 'choice', 'multi', 'yesno', 'scale', 'heading'];
export const FORM_LIMITS = {
  forms: 100, fields: 100, options: 60, titleChars: 120, descriptionChars: 1000,
  labelChars: 200, helpChars: 500, optionChars: 120, answerChars: 5000, responses: 300
};

const newId = () => crypto.randomBytes(6).toString('base64url');
const str = v => (typeof v === 'string' ? v : '');
const clip = (v, n) => str(v).trim().slice(0, n);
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
    created: had?.created || now,
    updated: now
  };
}

export function normalizeForms(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return { forms: list(r.forms).filter(f => typeof f.id === 'string' && Array.isArray(f.fields)) };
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

/** What a client sees: the published forms, each with when they last answered it. */
export function clientForms(lib, rec) {
  return lib.forms.filter(f => f.published).map(f => {
    const mine = rec.forms.filter(r => r.formId === f.id);
    const last = mine[mine.length - 1] || null;
    return { id: f.id, title: f.title, description: f.description, fields: f.fields, repeat: f.repeat, updated: f.updated,
      last: last ? { id: last.id, at: last.at, answers: last.answers } : null };
  });
}

/** A library row for the trainer: the form and how many answers it has had. */
export const formSummary = (f, responses = 0) => ({ ...f, responses });

export function createFormStore(dataDir, write) {
  const file = path.join(dataDir, 'forms.json');
  return {
    read() {
      try { return normalizeForms(JSON.parse(fs.readFileSync(file, 'utf8'))); }
      catch { return normalizeForms(null); }
    },
    save(lib) { write(file, JSON.stringify(lib)); }
  };
}
