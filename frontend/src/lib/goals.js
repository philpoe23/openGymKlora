// Klora: PB goals. A goal is one target on one exercise, set by the trainer or the client and
// kept in their coaching record on the server (api/training.js); how far along it is comes from
// the workouts they logged, read here, so the trainer's page and the client's own see the same.
//   lift   { w, r, unit }  heaviest set of at least r reps        "Bench press 100 kg × 1"
//   reps   { r }           most reps in one set                   "Pull-up 15 reps"
//   hold   { sec }         longest timed set                      "Plank 3:00"
//   cardio { km, min? }    one go of at least km; with min, at a pace that covers km in min
// Warm-up sets never count (metricRowsForEntry leaves them out), and a per-side set counts each
// side it finished. Pure: no store, no clock.

import { metricRowsForEntry } from './history.js'
import { isSideSet } from './workout-model.js'
import { convertWeight } from './units.js'
import { fmtNum } from './format.js'

export const GOAL_KINDS = ['lift', 'reps', 'hold', 'cardio']
const MODE = { lift: 'reps', reps: 'reps', hold: 'time', cardio: 'cardio' }

// The completed rows of one set: a per-side set gives each side it finished.
const doneParts = s => (isSideSet(s) ? [s.sides.L, s.sides.R].filter(x => x?.done === true) : [s])
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0)
const km = s => num(s.min) * num(s.speed) / 60

/** Each logged set on the goal's exercise as `{d, v}`: the number the goal measures, or null
 *  when the set does not qualify (a lift short of its reps, a run short of the distance). */
function samples(goal, workouts) {
  const out = []
  for (const w of workouts || []) {
    for (const entry of w?.entries || []) {
      if (entry?.id !== goal.ex) continue
      for (const s of metricRowsForEntry(entry, MODE[goal.kind])) {
        for (const p of doneParts(s)) {
          if (goal.kind === 'lift') out.push({ d: w.d, v: num(p.r) >= (goal.r || 1) ? num(p.w) : null, any: num(p.w) })
          else if (goal.kind === 'reps') out.push({ d: w.d, v: num(p.r) })
          else if (goal.kind === 'hold') out.push({ d: w.d, v: num(p.sec) })
          else out.push({ d: w.d, v: km(p) >= goal.km - 0.005 ? num(p.speed) : null, any: km(p) })
        }
      }
    }
  }
  return out.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0))
}

/** The goal's target in the measure `samples` reads: kg/lb in the profile's unit, reps, seconds,
 *  or for a timed run the speed (km/h) that covers the distance in time; a distance-only run
 *  has no speed to beat. */
export function goalTarget(goal, unit) {
  if (goal.kind === 'lift') return num(convertWeight(goal.w, goal.unit || unit, unit))
  if (goal.kind === 'reps') return num(goal.r)
  if (goal.kind === 'hold') return num(goal.sec)
  return goal.min ? goal.km / (goal.min / 60) : 0
}

/**
 * How far along a goal is:
 *   { best, pct 0..1, done, doneOn: 'YYYY-MM-DD' | null, sessions, longest? }
 * `best` is in the target's measure (null with nothing that qualifies yet). For a run it is the
 * best speed over the full distance, and `longest` the longest run in km, which is what a
 * distance-only goal (or a timed one not yet run in full) is measured by.
 */
export function goalProgress(goal, workouts, unit = 'kg') {
  const all = samples(goal, workouts)
  const target = goalTarget(goal, unit)
  const qualified = all.filter(x => x.v != null && x.v > 0)
  const best = qualified.length ? Math.max(...qualified.map(x => x.v)) : null
  const sessions = new Set(all.map(x => x.d)).size
  if (goal.kind === 'cardio') {
    const longest = all.length ? Math.max(...all.map(x => x.any)) : 0
    const byDistance = Math.min(1, longest / goal.km)
    if (!goal.min) {
      const hit = all.find(x => x.v != null)
      return { best: null, longest, pct: byDistance, done: !!hit, doneOn: hit?.d || null, sessions }
    }
    const hit = qualified.find(x => x.v >= target - 1e-9)
    // Not yet run in full: half the bar is the distance, the rest waits on the pace.
    const pct = best == null ? byDistance / 2 : Math.min(1, best / target)
    return { best, longest, pct, done: !!hit, doneOn: hit?.d || null, sessions }
  }
  const hit = qualified.find(x => x.v >= target - 1e-9)
  // A lift not yet done for the reps still shows the heaviest weight moved at all, at most 90%.
  let pct = best == null ? 0 : Math.min(1, best / target)
  if (goal.kind === 'lift' && best == null && all.length) pct = Math.min(0.9, Math.max(...all.map(x => x.any)) / target)
  return { best, pct, done: !!hit, doneOn: hit?.d || null, sessions }
}

const mmss = sec => {
  const s = Math.round(sec), m = Math.floor(s / 60), r = s % 60
  return m + ':' + String(r).padStart(2, '0')
}
const minutes = min => mmss(min * 60)

/** "100 kg × 3", "15 reps", "3:00", "5 km in 25:00" — the target, in the profile's unit. */
export function goalTargetText(goal, unit = 'kg') {
  if (goal.kind === 'lift') return fmtNum(goalTarget(goal, unit)) + ' ' + unit + (goal.r > 1 ? ' × ' + goal.r : '')
  if (goal.kind === 'reps') return goal.r + ' reps'
  if (goal.kind === 'hold') return mmss(goal.sec)
  return fmtNum(goal.km) + ' km' + (goal.min ? ' in ' + minutes(goal.min) : '')
}

/** The best so far in words ("Best 72.5 kg × 3", "Longest 4.8 km"), or null with nothing logged
 *  that counts. */
export function goalBestText(goal, p, unit = 'kg') {
  if (goal.kind === 'cardio') {
    if (p.best != null) return 'Best ' + fmtNum(goal.km) + ' km in ' + minutes(goal.km / p.best * 60)
    return p.longest ? 'Longest ' + fmtNum(Math.round(p.longest * 100) / 100) + ' km so far' : null
  }
  if (p.best == null) return null
  if (goal.kind === 'lift') return 'Best ' + fmtNum(p.best) + ' ' + unit + (goal.r > 1 ? ' × ' + goal.r : '')
  if (goal.kind === 'reps') return 'Best ' + p.best + ' reps'
  return 'Best ' + mmss(p.best)
}

/** Open goals first (nearest due date, then closest to done), then the ones reached, newest
 *  first. Each comes with its progress. */
export function sortedGoals(goals, workouts, unit = 'kg') {
  const rows = (goals || []).map(g => ({ goal: g, p: goalProgress(g, workouts, unit) }))
  const open = rows.filter(x => !x.p.done).sort((a, b) =>
    (a.goal.due || '9999') < (b.goal.due || '9999') ? -1 : (a.goal.due || '9999') > (b.goal.due || '9999') ? 1 : b.p.pct - a.p.pct)
  const done = rows.filter(x => x.p.done).sort((a, b) => (a.p.doneOn < b.p.doneOn ? 1 : -1))
  return [...open, ...done]
}

/** "1:30" or "90" typed for a hold, as seconds; null when it is not a time. */
export function parseHold(text) {
  const t = String(text ?? '').trim()
  const m = /^(\d+):([0-5]?\d)$/.exec(t)
  if (m) return +m[1] * 60 + +m[2]
  return /^\d+$/.test(t) ? +t : null
}

/** "25", "25:30" typed for a run's time, as minutes; null when it is not one. */
export function parseMinutes(text) {
  const t = String(text ?? '').trim()
  const m = /^(\d+):([0-5]?\d)$/.exec(t)
  if (m) return +m[1] + +m[2] / 60
  return /^\d+(\.\d+)?$/.test(t) && +t > 0 ? +t : null
}
