/* The client's onboarding forms (Klora Fitness): the Client Consultation Form and the Adult
 * Pre-Exercise Screening System (APSS V2, 2019), filled in once on the phone app.
 *
 * Kept in the client's coaching record (`training-<uid>.json`, field `intake`), not in their state
 * document, for the same reason as the rest of that record: the state document is the client's
 * own, synced from their devices. The trainer reads it; nobody else does.
 *
 * `sanitize` keeps only the known fields, each as its kind (text capped, numbers in a sane range,
 * yes/no as booleans); `assess` reads the APSS rules off the answers (stage 1: any "yes" means
 * medical guidance first; question 7: the weighted minutes; stage 2: the risk factors). Both pure.
 */

import { cut } from './records.js';

const TEXT = 1000;
const SHORT = 120;

const str = (v, n = TEXT) => (typeof v === 'string' ? cut(v.trim(), n) : '');
const bool = v => (v === true ? true : v === false ? false : null);
const num = (v, lo, hi) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 100) / 100 : null;
};
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const oneOf = (v, opts) => (opts.includes(v) ? v : null);

export const SEXES = ['female', 'male', 'other'];
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const LENGTHS = ['<30', '30-45', '45-60', '>60'];

/** The six APSS stage 1 questions, in the form's order. */
export const STAGE1 = [
  'Has your medical practitioner ever told you that you have a heart condition or have you ever suffered a stroke?',
  'Do you ever experience unexplained pains or discomfort in your chest at rest or during physical activity/exercise?',
  'Do you ever feel faint, dizzy or lose balance during physical activity/exercise?',
  'Have you had an asthma attack requiring immediate medical attention at any time over the last 12 months?',
  'If you have diabetes (type 1 or 2) have you had trouble controlling your blood sugar (glucose) in the last 3 months?',
  'Do you have any other conditions that may require special consideration for you to exercise?'
];

const yesWith = (v, extra = {}) => {
  const o = obj(v);
  const out = { yes: bool(o.yes), details: str(o.details) };
  for (const [k, f] of Object.entries(extra)) out[k] = f(o[k]);
  return out;
};
const meds = v => { const o = obj(v); return { yes: bool(o.yes), details: str(o.details) }; };
const dose = v => { const o = obj(v); return { sessions: num(o.sessions, 0, 50), minutes: num(o.minutes, 0, 5000) }; };
const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Answers as sent by a client, reduced to the known fields. */
export function sanitize(raw) {
  const r = obj(raw);
  const about = obj(r.about), em = obj(r.emergency), act = obj(r.activity), h = obj(r.health);
  const g = obj(r.goals), tr = obj(r.training), c = obj(r.consent);
  const stage1 = Array.isArray(r.stage1) ? r.stage1 : [];
  const firstName = str(about.firstName, SHORT), lastName = str(about.lastName, SHORT);
  return {
    v: 1,
    about: {
      // `name` stays, "First Last" when sent split, so answers of either shape read the same.
      firstName, lastName, name: str(about.name, SHORT) || cut([firstName, lastName].filter(Boolean).join(' '), SHORT),
      dob: isDate(about.dob) ? about.dob : '',
      sex: oneOf(about.sex, SEXES), email: str(about.email, SHORT), phone: str(about.phone, 40)
    },
    emergency: { name: str(em.name, SHORT), phone: str(em.phone, 40), relationship: str(em.relationship, SHORT) },
    stage1: STAGE1.map((_, i) => bool(stage1[i])),
    stage1Details: str(r.stage1Details),
    activity: { light: dose(act.light), moderate: dose(act.moderate), vigorous: dose(act.vigorous) },
    health: {
      family: (Array.isArray(h.family) ? h.family : []).slice(0, 6).map(obj)
        .map(f => ({ relationship: str(f.relationship, SHORT), age: num(f.age, 0, 120) }))
        .filter(f => f.relationship || f.age != null),
      smoking: yesWith(h.smoking),
      weightKg: num(h.weightKg, 20, 400), heightCm: num(h.heightCm, 80, 250), waistCm: num(h.waistCm, 30, 250),
      bp: yesWith(h.bp, { systolic: v => num(v, 50, 300), diastolic: v => num(v, 30, 200), meds }),
      cholesterol: yesWith(h.cholesterol, {
        total: v => num(v, 0, 30), hdl: v => num(v, 0, 10), ldl: v => num(v, 0, 20), triglycerides: v => num(v, 0, 50), meds
      }),
      glucose: yesWith(h.glucose, { fasting: v => num(v, 0, 40), meds }),
      medication: yesWith(h.medication),
      hospital: yesWith(h.hospital),
      pregnancy: yesWith(h.pregnancy),
      musculoskeletal: yesWith(h.musculoskeletal)
    },
    goals: Object.fromEntries(['improve', 'where', 'why', 'when', 'feelNow', 'feelWant', 'feelMissed', 'habits', 'change', 'help']
      .map(k => [k, str(g[k], ['feelNow', 'feelWant', 'feelMissed'].includes(k) ? SHORT : TEXT)])),
    training: {
      daysPerWeek: num(tr.daysPerWeek, 0, 7),
      days: DAYS.filter(d => Array.isArray(tr.days) && tr.days.includes(d)),
      times: str(tr.times, SHORT), length: oneOf(tr.length, LENGTHS),
      favourite: str(tr.favourite), leastFavourite: str(tr.leastFavourite),
      thinking: str(tr.thinking), pastCoach: str(tr.pastCoach), ideal: str(tr.ideal), other: str(tr.other)
    },
    consent: {
      agreed: c.agreed === true, adult: c.adult === true, accurate: c.accurate === true,
      signature: str(c.signature, SHORT)
    }
  };
}

/** Why a sanitized form cannot be accepted yet, or null. */
export function missing(a) {
  if (!a.about.name) return 'your name is missing';
  if (!a.about.dob) return 'your date of birth is missing';
  if (!a.emergency.name || !a.emergency.phone) return 'an emergency contact is missing';
  if (a.stage1.some(x => x === null)) return 'every health check question needs a yes or a no';
  if (!a.consent.agreed || !a.consent.adult || !a.consent.accurate) return 'the agreement has not been accepted';
  if (!a.consent.signature) return 'the agreement has not been signed';
  return null;
}

/** Whole years between a YYYY-MM-DD birth date and `now`. */
export function ageOn(dob, now = Date.now()) {
  if (!isDate(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const t = new Date(now);
  let age = t.getUTCFullYear() - y;
  if (t.getUTCMonth() + 1 < m || (t.getUTCMonth() + 1 === m && t.getUTCDate() < d)) age--;
  return age >= 0 && age < 130 ? age : null;
}

/** APSS question 7: (light + moderate) + 2 × vigorous minutes a week. */
export const weightedMinutes = act =>
  (act.light.minutes || 0) + (act.moderate.minutes || 0) + 2 * (act.vigorous.minutes || 0);

export const bmiOf = (kg, cm) => (kg && cm ? Math.round((kg / ((cm / 100) ** 2)) * 10) / 10 : null);

/** What the answers say, by the APSS rules: what the trainer is shown at the top. */
export function assess(a, now = Date.now()) {
  const h = a.health;
  const age = ageOn(a.about.dob, now);
  const minutes = weightedMinutes(a.activity);
  const bmi = bmiOf(h.weightKg, h.heightCm);
  const risks = [];
  const add = (key, text) => risks.push({ key, text });
  if (age != null && ((a.about.sex === 'male' && age >= 45) || (a.about.sex === 'female' && age >= 55))) add('age', `Age ${age}`);
  const early = h.family.filter(f => f.age != null && f.age < 55);
  if (early.length) add('family', 'Family history of heart disease before 55 (' + early.map(f => f.relationship || 'relative').join(', ') + ')');
  if (h.smoking.yes) add('smoking', 'Smokes, or quit in the last 6 months');
  if (bmi != null && bmi >= 30) add('bmi', `BMI ${bmi}`);
  if (h.waistCm != null && ((a.about.sex === 'male' && h.waistCm > 94) || (a.about.sex === 'female' && h.waistCm > 80))) add('waist', `Waist ${h.waistCm} cm`);
  if (h.bp.yes || (h.bp.systolic ?? 0) >= 140 || (h.bp.diastolic ?? 0) >= 90) add('bp', 'High blood pressure');
  const ch = h.cholesterol;
  if (ch.yes || (ch.total ?? 0) >= 5.2 || (ch.hdl != null && ch.hdl < 1.0) || (ch.ldl ?? 0) >= 3.4 || (ch.triglycerides ?? 0) >= 1.7) add('cholesterol', 'High cholesterol / blood lipids');
  if (h.glucose.yes || (h.glucose.fasting ?? 0) >= 5.5) add('glucose', 'High blood sugar');
  if (h.medication.yes) add('medication', 'Takes prescribed medication');
  if (h.hospital.yes) add('hospital', 'In hospital in the last 12 months');
  if (h.pregnancy.yes) add('pregnancy', 'Pregnant, or gave birth in the last 12 months');
  if (h.musculoskeletal.yes) add('musculoskeletal', 'Muscle, bone or joint problem made worse by exercise');
  const yes = a.stage1.map((x, i) => (x ? i + 1 : 0)).filter(Boolean);
  return {
    age, bmi, minutes,
    stage1Yes: yes,
    seekGuidance: yes.length > 0,
    activity: minutes >= 150 ? 'continue' : 'build',
    risks
  };
}

/** One roster row's view: done or not, and whether the trainer has anything to look at first. */
export function intakeSummary(intake) {
  if (!intake) return null;
  const s = assess(sanitize(intake.answers), intake.at);
  return { at: intake.at, seekGuidance: s.seekGuidance, risks: s.risks.length };
}
