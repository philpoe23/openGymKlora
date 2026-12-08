/* Trainer ↔ client coaching record (Klora Fitness).
 *
 * One file per client, `training-<uid>.json` beside their state file: the trainer's private
 * notes, the routines she has sent them, and the check-in thread between the two. Kept out of
 * the client's state document on purpose: that document is the client's own, synced from their
 * devices with its own write ids, and a server-side write into it would race their next push.
 * An assignment is a plan bundle (the plan-share file format) the client adds to their own plan
 * from their device, through the same merge an imported plan file takes.
 *
 * Everything here but `createTrainingStore` is pure, so the rules have tests of their own.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const LIMITS = {
  noteChars: 2000, messageChars: 1000, nameChars: 60, assignNoteChars: 500,
  notes: 200, messages: 500, assignments: 100, bundleBytes: 200_000,
  programs: 200, programNoteChars: 1000,
  goals: 50, goalNoteChars: 200, goalNameChars: 80
};

const id = () => crypto.randomBytes(8).toString('base64url');
const str = v => (typeof v === 'string' ? v : '');
const list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)) : []);

/** A record as read from disk, every list present and every entry an object. */
export function normalize(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const seen = r.seen && typeof r.seen === 'object' ? r.seen : {};
  return {
    notes: list(r.notes), assignments: list(r.assignments), messages: list(r.messages),
    goals: list(r.goals),
    // The trainer's own forms they have answered (forms.js).
    forms: list(r.forms).filter(f => typeof f.formId === 'string' && Array.isArray(f.fields)),
    seen: { trainer: +seen.trainer || 0, client: +seen.client || 0 },
    // The onboarding forms (intake.js): `{answers, at}` once the client has sent them.
    intake: r.intake && typeof r.intake === 'object' && r.intake.answers && typeof r.intake.answers === 'object' ? r.intake : null,
    // When they finished onboarding: every onboarding form sent once (forms.js onboardingDone).
    onboarded: Number.isFinite(+r.onboarded) && +r.onboarded > 0 ? +r.onboarded : 0
  };
}

// Newest kept when a list is full: the thread is a conversation, not an archive.
const capped = (arr, n) => (arr.length > n ? arr.slice(arr.length - n) : arr);

export function addNote(rec, textIn, now = Date.now()) {
  const text = str(textIn).trim().slice(0, LIMITS.noteChars);
  if (!text) throw Object.assign(new Error('note is empty'), { status: 400, input: true });
  const note = { id: id(), text, at: now };
  rec.notes = capped([...rec.notes, note], LIMITS.notes);
  return note;
}

export function deleteNote(rec, noteId) {
  const before = rec.notes.length;
  rec.notes = rec.notes.filter(n => n.id !== noteId);
  return rec.notes.length !== before;
}

export function addMessage(rec, from, textIn, now = Date.now()) {
  if (from !== 'client' && from !== 'trainer') throw new Error('bad sender');
  const text = str(textIn).trim().slice(0, LIMITS.messageChars);
  if (!text) throw Object.assign(new Error('message is empty'), { status: 400, input: true });
  const msg = { id: id(), from, text, at: now };
  rec.messages = capped([...rec.messages, msg], LIMITS.messages);
  // Writing in the thread means having read it.
  rec.seen[from] = now;
  return msg;
}

/** A plan bundle as the plan-share format writes it; refused if it is not one, or too big. */
export function validBundle(bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) return false;
  if (!bundle.opengym_plan || !Array.isArray(bundle.routines) || !bundle.routines.length) return false;
  if (!bundle.routines.every(r => r && typeof r === 'object' && Array.isArray(r.ex))) return false;
  return Buffer.byteLength(JSON.stringify(bundle)) <= LIMITS.bundleBytes;
}

const exerciseCount = bundle => bundle.routines.reduce((n, r) => n + r.ex.length, 0);

/**
 * How the client's week is set when they add an assignment, or null to leave their week alone:
 *  - `{ mode: 'days', week: { [getDay() 0..6]: [routineId] } }` — the trainer pins each day of
 *    the program to weekdays; adding it replaces the client's week schedule.
 *  - `{ mode: 'perWeek', days: 1..7 }` — a target; the client picks which weekdays when adding.
 * Routine ids that are not in the bundle are dropped; a `days` week left empty is null.
 */
export function normalizeSchedule(schedule, bundle) {
  if (!schedule || typeof schedule !== 'object') return null;
  if (schedule.mode === 'perWeek') {
    const days = Math.round(+schedule.days);
    return days >= 1 && days <= 7 ? { mode: 'perWeek', days } : null;
  }
  if (schedule.mode === 'days' && schedule.week && typeof schedule.week === 'object') {
    const ids = new Set(bundle.routines.map(r => r.id));
    const week = {};
    for (const [d, v] of Object.entries(schedule.week)) {
      if (!/^[0-6]$/.test(d)) continue;
      const keep = [...new Set([].concat(v).filter(x => typeof x === 'string' && ids.has(x)))];
      if (keep.length) week[d] = keep;
    }
    return Object.keys(week).length ? { mode: 'days', week } : null;
  }
  return null;
}

export function addAssignment(rec, { name, note, bundle, programId, schedule }, now = Date.now()) {
  if (!validBundle(bundle)) throw Object.assign(new Error('not a plan'), { status: 400, input: true });
  if (!exerciseCount(bundle)) throw Object.assign(new Error('there are no exercises in it yet'), { status: 400, input: true });
  const sched = normalizeSchedule(schedule, bundle);
  // A pinned week travels in the bundle itself, where the plan merge already reads one from.
  if (sched?.mode === 'days') bundle = { ...bundle, week: sched.week };
  const a = {
    id: id(), at: now,
    name: str(name).trim().slice(0, LIMITS.nameChars) || str(bundle.routines[0]?.name).slice(0, LIMITS.nameChars) || 'Routine',
    note: str(note).trim().slice(0, LIMITS.assignNoteChars),
    routines: bundle.routines.length,
    exercises: exerciseCount(bundle),
    ...(str(programId) ? { programId: str(programId).slice(0, 40) } : {}),
    ...(sched ? { schedule: sched } : {}),
    bundle, accepted: null
  };
  rec.assignments = capped([...rec.assignments, a], LIMITS.assignments);
  return a;
}

/** Only one the client has not added yet can be taken back. */
export function withdrawAssignment(rec, assignmentId) {
  const a = rec.assignments.find(x => x.id === assignmentId);
  if (!a) return 'missing';
  if (a.accepted) return 'accepted';
  rec.assignments = rec.assignments.filter(x => x !== a);
  return 'ok';
}

export function acceptAssignment(rec, assignmentId, now = Date.now()) {
  const a = rec.assignments.find(x => x.id === assignmentId);
  if (!a) return null;
  if (!a.accepted) a.accepted = now;
  return a;
}

/* ---------- goals: a PB to hit on one exercise, set by the trainer or the client ----------
 * kind 'lift':   w (in `unit`) for r reps            "Bench 100 kg × 1"
 *      'reps':   r reps in one set                   "15 pull-ups"
 *      'hold':   sec seconds in one set              "Plank 3:00"
 *      'cardio': km in one go, within min minutes    "5 km in 25 min" (min optional)
 * Progress is read from the logged workouts on the device that shows it (frontend lib/goals.js);
 * all this end keeps is the target itself. Who set it decides who may change it: the trainer any
 * goal of her client's, a client only their own. */
export const GOAL_KINDS = ['lift', 'reps', 'hold', 'cardio'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const bad = msg => Object.assign(new Error(msg), { status: 400, input: true });
const within = (v, lo, hi) => { const n = +v; return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

/** A goal as sent, checked and trimmed to what its kind needs; throws a 400 when it is not one. */
export function cleanGoal(raw, by, now = Date.now()) {
  const g = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (!GOAL_KINDS.includes(g.kind)) throw bad('pick what kind of goal it is');
  const ex = str(g.ex).trim().slice(0, 40);
  if (!ex) throw bad('pick an exercise');
  const out = { id: str(g.id).slice(0, 20) || id(), by, kind: g.kind, ex, at: now };
  const exName = str(g.exName).trim().slice(0, LIMITS.goalNameChars);
  if (exName) out.exName = exName;
  if (g.kind === 'lift') {
    const w = within(g.w, 0.25, 2000), r = within(Math.round(+g.r || 1), 1, 100);
    if (w == null || r == null) throw bad('give the weight to lift');
    Object.assign(out, { w: Math.round(w * 100) / 100, r, unit: g.unit === 'lb' ? 'lb' : 'kg' });
  } else if (g.kind === 'reps') {
    const r = within(Math.round(+g.r), 1, 1000);
    if (r == null) throw bad('give the number of reps');
    out.r = r;
  } else if (g.kind === 'hold') {
    const sec = within(Math.round(+g.sec), 1, 36000);
    if (sec == null) throw bad('give the time to hold');
    out.sec = sec;
  } else {
    const km = within(g.km, 0.01, 1000);
    if (km == null) throw bad('give the distance');
    out.km = Math.round(km * 1000) / 1000;
    if (g.min != null && g.min !== '') {
      const min = within(g.min, 0.1, 6000);
      if (min == null) throw bad('give the time in minutes');
      out.min = Math.round(min * 100) / 100;
    }
  }
  if (DAY.test(str(g.due))) out.due = g.due;
  const note = str(g.note).trim().slice(0, LIMITS.goalNoteChars);
  if (note) out.note = note;
  return out;
}

/** Adds a goal, or replaces the one with its id. `who` is 'trainer' or 'client': a client may
 *  only replace a goal of their own. Returns the goal, or 'forbidden'. */
export function setGoal(rec, raw, who, now = Date.now()) {
  const i = rec.goals.findIndex(x => x.id === str(raw?.id));
  if (i >= 0 && who === 'client' && rec.goals[i].by !== 'client') return 'forbidden';
  // A goal keeps who first set it, and when; editing it only changes the target.
  const goal = cleanGoal({ ...raw, id: i >= 0 ? rec.goals[i].id : '' }, i >= 0 ? rec.goals[i].by : who, i >= 0 ? rec.goals[i].at : now);
  if (i >= 0) rec.goals[i] = goal;
  else {
    if (rec.goals.length >= LIMITS.goals) throw bad('that is as many goals as one person can keep');
    rec.goals.push(goal);
  }
  return goal;
}

/** 'ok', 'missing', or 'forbidden' (a client deleting the trainer's goal). */
export function deleteGoal(rec, goalId, who) {
  const g = rec.goals.find(x => x.id === goalId);
  if (!g) return 'missing';
  if (who === 'client' && g.by !== 'client') return 'forbidden';
  rec.goals = rec.goals.filter(x => x !== g);
  return 'ok';
}

/** Messages the other side wrote since `who` last looked. */
export const unreadFor = (rec, who) =>
  rec.messages.filter(m => m.from !== who && m.at > (rec.seen[who] || 0)).length;

/** What the client gets: everything but the trainer's private notes. */
export function clientView(rec) {
  return {
    assignments: [...rec.assignments].reverse(),
    messages: rec.messages,
    goals: rec.goals,
    unread: unreadFor(rec, 'client')
  };
}

/** One roster row's coaching half (the training half comes from the state file). */
export function rosterSummary(rec) {
  const last = rec.messages[rec.messages.length - 1] || null;
  return {
    unread: unreadFor(rec, 'trainer'),
    pending: rec.assignments.filter(a => !a.accepted).length,
    lastMessage: last ? { from: last.from, text: last.text.slice(0, 120), at: last.at } : null,
    notes: rec.notes.length
  };
}

/** The distinct dates (YYYY-MM-DD) trained in the last `days` days, oldest first. */
export function recentDays(workouts, days, now = Date.now()) {
  const since = new Date(now - days * 86400000).toISOString().slice(0, 10);
  return [...new Set(workouts.map(w => w.d).filter(d => typeof d === 'string' && d.slice(0, 10) >= since).map(d => d.slice(0, 10)))].sort();
}

/** Workouts logged in the last `days` days, by the workout's own date (`d`, YYYY-MM-DD). */
export function recentCount(workouts, days, now = Date.now()) {
  const since = new Date(now - days * 86400000).toISOString().slice(0, 10);
  return workouts.filter(w => typeof w.d === 'string' && w.d >= since).length;
}

/* ---------- the trainer's program library ----------
 * Programs she builds once and hands to any number of clients: `programs.json`, one list for the
 * instance. A program is a plan bundle plus a name and a description; assigning one copies its
 * bundle into the client's record, so editing the program later never changes what a client has.
 */

export function normalizePrograms(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return { programs: list(r.programs).filter(p => typeof p.id === 'string' && validBundle(p.bundle)) };
}

/** Create or replace one program (by id); a new one goes to the top of the list. */
export function saveProgram(lib, { id: pid, name, note, bundle, forClient }, owner, now = Date.now()) {
  if (!validBundle(bundle)) throw Object.assign(new Error('a program needs at least one day'), { status: 400, input: true });
  const key = str(pid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || id();
  const had = lib.programs.find(p => p.id === key);
  if (!had && lib.programs.length >= LIMITS.programs) throw Object.assign(new Error('the program library is full'), { status: 400, input: true });
  const program = {
    id: key, owner: had?.owner || owner,
    name: str(name).trim().slice(0, LIMITS.nameChars) || 'Untitled program',
    note: str(note).trim().slice(0, LIMITS.programNoteChars),
    // Klora: the client it was started for from their page; theirs as a draft until it is set.
    // Left out of a save, it keeps what it had.
    ...(str(forClient === undefined ? had?.forClient : forClient) ? { forClient: str(forClient === undefined ? had.forClient : forClient).slice(0, 40) } : {}),
    bundle, created: had?.created || now, updated: now
  };
  lib.programs = had ? lib.programs.map(p => (p === had ? program : p)) : [program, ...lib.programs];
  return program;
}

export function deleteProgram(lib, pid) {
  const before = lib.programs.length;
  lib.programs = lib.programs.filter(p => p.id !== pid);
  return lib.programs.length !== before;
}

/** A library row: what the list shows, without the bundle. `assigned` counts clients holding it. */
export function programSummary(p, assigned = 0) {
  return {
    id: p.id, name: p.name, note: p.note, created: p.created, updated: p.updated,
    days: p.bundle.routines.length, exercises: exerciseCount(p.bundle),
    dayNames: p.bundle.routines.map(r => str(r.name).slice(0, LIMITS.nameChars)), assigned,
    // Klora: how many weeks its block runs (frontend lib/block-dates.js), and whose draft it is.
    weeks: blockWeeksOf(p.bundle),
    ...(p.forClient ? { forClient: p.forClient } : {})
  };
}

const blockWeeksOf = bundle => {
  const n = Math.round(+bundle.routines[0]?.blockWeeks);
  return Number.isFinite(n) && n >= 1 ? Math.min(52, n) : null;
}

/* ---------- the trainer's own exercise videos ----------
 * One link per exercise (built-in id or a custom one), for the whole instance: `videos.json`,
 * `{ videos: { [exerciseId]: { url, at } } }`. A client's app shows it in place of the built-in
 * demo. Only http(s) links are kept; YouTube, Vimeo, a Drive or Instagram link all qualify.
 */
export const VIDEO_LIMITS = { urlChars: 500, idChars: 60, videos: 2000 };

export function normalizeVideos(raw) {
  const v = raw && typeof raw === 'object' && raw.videos && typeof raw.videos === 'object' ? raw.videos : {};
  const out = {};
  for (const [k, e] of Object.entries(v)) if (e && typeof e.url === 'string' && videoUrl(e.url)) out[k] = { url: e.url, at: +e.at || 0 };
  const h = raw && typeof raw === 'object' && raw.howto && typeof raw.howto === 'object' ? raw.howto : {};
  const howto = {};
  for (const [k, e] of Object.entries(h)) {
    const steps = cleanSteps(e?.steps);
    if (steps.length) howto[k] = { steps, at: +e.at || 0 };
  }
  return { videos: out, howto };
}

/* The trainer's own "How to" steps per exercise, kept in the same file as her video links and
   shown everywhere in place of the catalogue's steps. */
export const HOWTO_LIMITS = { steps: 20, stepChars: 400, entries: 2000 };
const cleanSteps = raw => (Array.isArray(raw) ? raw : [])
  .map(s => str(s).replace(/\s+/g, ' ').trim().slice(0, HOWTO_LIMITS.stepChars))
  .filter(Boolean).slice(0, HOWTO_LIMITS.steps);

/** Set (or with no steps, clear) one exercise's steps. Returns the steps, or null if cleared. */
export function setHowto(lib, exerciseId, stepsIn, now = Date.now()) {
  const key = str(exerciseId).trim().slice(0, VIDEO_LIMITS.idChars);
  if (!key) throw Object.assign(new Error('which exercise?'), { status: 400, input: true });
  lib.howto ||= {};
  const steps = cleanSteps(stepsIn);
  if (!steps.length) { delete lib.howto[key]; return null; }
  if (!lib.howto[key] && Object.keys(lib.howto).length >= HOWTO_LIMITS.entries) throw Object.assign(new Error('too many exercises with your own steps'), { status: 400, input: true });
  lib.howto[key] = { steps, at: now };
  return steps;
}

/** `{ [exerciseId]: [step, ...] }` */
export const howtoMap = lib => Object.fromEntries(Object.entries(lib.howto || {}).map(([k, e]) => [k, e.steps]));

/** The link as stored, or null when it is not an http(s) address. */
export function videoUrl(raw) {
  const s = str(raw).trim();
  if (!s || s.length > VIDEO_LIMITS.urlChars) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
}

/** Set (or with an empty url, clear) one exercise's link. Returns the entry, or null if cleared. */
export function setVideo(lib, exerciseId, urlIn, now = Date.now()) {
  const key = str(exerciseId).trim().slice(0, VIDEO_LIMITS.idChars);
  if (!key) throw Object.assign(new Error('which exercise?'), { status: 400, input: true });
  if (!str(urlIn).trim()) { delete lib.videos[key]; return null; }
  const url = videoUrl(urlIn);
  if (!url) throw Object.assign(new Error('that is not a web link'), { status: 400, input: true });
  if (!lib.videos[key] && Object.keys(lib.videos).length >= VIDEO_LIMITS.videos) throw Object.assign(new Error('too many videos'), { status: 400, input: true });
  lib.videos[key] = { url, at: now };
  return lib.videos[key];
}

/** What every signed-in device reads: `{ [exerciseId]: url }`. */
export const videoMap = lib => Object.fromEntries(Object.entries(lib.videos).map(([k, e]) => [k, e.url]));

export function createVideoStore(dataDir, write) {
  const file = path.join(dataDir, 'videos.json');
  return {
    read() {
      try { return normalizeVideos(JSON.parse(fs.readFileSync(file, 'utf8'))); }
      catch { return normalizeVideos(null); }
    },
    save(lib) { write(file, JSON.stringify(lib)); }
  };
}

export function createProgramStore(dataDir, write) {
  const file = path.join(dataDir, 'programs.json');
  return {
    read() {
      try { return normalizePrograms(JSON.parse(fs.readFileSync(file, 'utf8'))); }
      catch { return normalizePrograms(null); }
    },
    save(lib) { write(file, JSON.stringify(lib)); }
  };
}

export function createTrainingStore(dataDir, write) {
  const file = uid => path.join(dataDir, 'training-' + uid.replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
  return {
    read(uid) {
      try { return normalize(JSON.parse(fs.readFileSync(file(uid), 'utf8'))); }
      catch { return normalize(null); }
    },
    save(uid, rec) { write(file(uid), JSON.stringify(rec)); },
    remove(uid) { try { fs.unlinkSync(file(uid)); } catch { /* none kept */ } }
  };
}
