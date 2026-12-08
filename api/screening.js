/* Klora: the pre-exercise screening read-out (APSS V2), worked out from a client's answers to the
 * trainer's forms (forms.js). It reads what a field is marked as, not its id or wording, so the
 * trainer can rewrite the questions, and add her own, and the read-out keeps up:
 *
 *   yes/no  flag: 'clearance'   a yes means medical clearance first (APSS stage 1)
 *           flag: 'risk'        a yes is a risk factor (stage 2); `flagText` names it
 *   number  role: weight | height | waist | minLight | minModerate | minVigorous |
 *                 systolic | diastolic | cholTotal | hdl | ldl | triglycerides | glucose
 *   date    role: dob
 *   choice  role: sex           an answer starting "F" is female, "M" male
 *
 * The stage 2 thresholds are the APSS ones. A number over its threshold and a yes/no on the same
 * thing (blood pressure, cholesterol, blood sugar) make one risk factor, not two.
 * Pure: `now` is passed in.
 */

export const ROLES = {
  number: ['weight', 'height', 'waist', 'minLight', 'minModerate', 'minVigorous', 'systolic', 'diastolic', 'cholTotal', 'hdl', 'ldl', 'triglycerides', 'glucose'],
  date: ['dob'],
  choice: ['sex']
};
export const FLAGS = ['clearance', 'risk'];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whole years between a YYYY-MM-DD birth date and `now`. */
export function ageOn(dob, now = Date.now()) {
  if (typeof dob !== 'string' || !DAY.test(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const t = new Date(now);
  let age = t.getUTCFullYear() - y;
  if (t.getUTCMonth() + 1 < m || (t.getUTCMonth() + 1 === m && t.getUTCDate() < d)) age--;
  return age >= 0 && age < 130 ? age : null;
}

export const bmiOf = (kg, cm) => (kg && cm ? Math.round((kg / ((cm / 100) ** 2)) * 10) / 10 : null);

/** Every answer of a client's latest response to each form, each with the field it answers. */
function latestAnswers(responses) {
  const latest = new Map();
  for (const r of responses || []) if (!latest.has(r.formId) || latest.get(r.formId).at <= r.at) latest.set(r.formId, r);
  const out = [];
  for (const r of [...latest.values()].sort((a, b) => a.at - b.at)) {
    for (const f of r.fields || []) if (f.type !== 'heading' && r.answers && f.id in r.answers) out.push({ field: f, value: r.answers[f.id], at: r.at });
  }
  return out;
}

/**
 * The read-out from a client's form responses, or null when none of them holds a screening
 * question (nothing flagged, nothing with a role):
 *   { seekGuidance, clearance: [text], risks: [{ key, text }], age, bmi, minutes, activity, at }
 * `minutes` is APSS question 7, light + moderate + 2 × vigorous; `activity` is 'continue' at 150
 * or more, 'build' under, null when they gave none.
 */
export function screen(responses, now = Date.now()) {
  const answers = latestAnswers(responses);
  const marked = answers.filter(a => a.field.flag || a.field.role);
  if (!marked.length) return null;
  const role = {};
  for (const a of marked) if (a.field.role) role[a.field.role] = a.value;
  const n = k => (typeof role[k] === 'number' && Number.isFinite(role[k]) ? role[k] : null);
  const sexText = typeof role.sex === 'string' ? role.sex.trim().toLowerCase() : '';
  const sex = sexText.startsWith('f') ? 'female' : sexText.startsWith('m') ? 'male' : null;
  const age = ageOn(role.dob, now);
  const bmi = bmiOf(n('weight'), n('height'));
  const doses = ['minLight', 'minModerate', 'minVigorous'].map(n);
  const minutes = doses.some(v => v != null) ? (doses[0] || 0) + (doses[1] || 0) + 2 * (doses[2] || 0) : null;

  const clearance = marked.filter(a => a.field.flag === 'clearance' && a.value === true).map(a => a.field.flagText || a.field.label);
  const risks = [];
  const add = (key, text) => { if (!risks.some(r => r.key === key)) risks.push({ key, text }); };
  if (age != null && ((sex === 'male' && age >= 45) || (sex === 'female' && age >= 55))) add('age', `Age ${age}`);
  if (bmi != null && bmi >= 30) add('bmi', `BMI ${bmi}`);
  const waist = n('waist');
  if (waist != null && ((sex === 'male' && waist > 94) || (sex === 'female' && waist > 80))) add('waist', `Waist ${waist} cm`);
  for (const a of marked) if (a.field.flag === 'risk' && a.value === true) add(a.field.id, a.field.flagText || a.field.label);
  // Measured over the APSS line, without a yes to the question: the same risk, named the same.
  const over = (key, text, hit) => { if (hit && !risks.some(r => r.text === text)) add(key, text); };
  over('bp', 'High blood pressure', (n('systolic') ?? 0) >= 140 || (n('diastolic') ?? 0) >= 90);
  over('cholesterol', 'High cholesterol / blood lipids',
    (n('cholTotal') ?? 0) >= 5.2 || (n('hdl') != null && n('hdl') < 1.0) || (n('ldl') ?? 0) >= 3.4 || (n('triglycerides') ?? 0) >= 1.7);
  over('glucose', 'High blood sugar', (n('glucose') ?? 0) >= 5.5);

  return {
    seekGuidance: clearance.length > 0, clearance, risks, age, bmi, minutes,
    activity: minutes == null ? null : minutes >= 150 ? 'continue' : 'build',
    at: Math.max(...marked.map(a => a.at))
  };
}
