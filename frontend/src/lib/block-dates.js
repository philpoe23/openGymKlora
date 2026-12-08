// Klora: when a block (lib/blocks.js) is on. Like its name, a block's run is kept on each of its
// days, so it syncs and travels with them:
//   blockDraft: true          still being built: none of its days is on the schedule yet
//   blockWeeks: 8             how long it lasts once it starts (1..BLOCK_WEEKS_MAX)
//   blockStart: 'YYYY-MM-DD'  the day it starts; it ends after blockWeeks weeks
// A block with none of them (one made before blocks had a length) is simply on, for good.
// Kept apart from blocks.js, with no imports, so the schedule (history.js effectiveRoutineIds)
// can read it without pulling the editing helpers in. Pure: dates are passed in.

export const BLOCK_WEEKS_MAX = 52

const DAY = /^\d{4}-\d{2}-\d{2}$/
const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00')
  d.setDate(d.getDate() + n)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000)

/** A length in weeks as kept: a whole number 1..52, or null for none. */
export const cleanWeeks = v => {
  const n = Math.round(+v)
  return Number.isFinite(n) && n >= 1 ? Math.min(BLOCK_WEEKS_MAX, n) : null
}

/** A block's run, read off any one of its days. */
export function blockRun(day) {
  return {
    draft: day?.blockDraft === true,
    weeks: cleanWeeks(day?.blockWeeks),
    start: typeof day?.blockStart === 'string' && DAY.test(day.blockStart) ? day.blockStart : null,
  }
}

/** The last day of a run (inclusive), or null when it has no end. */
export function blockLastDay(run) {
  return run.start && run.weeks ? addDays(run.start, run.weeks * 7 - 1) : null
}

/**
 * Where a block stands on `iso`:
 *   { state: 'draft' | 'upcoming' | 'live' | 'finished', week, weeks, start, last }
 * `week` is the week of the block `iso` falls in (1-based) while it runs, else null.
 */
export function blockState(day, iso) {
  const run = blockRun(day)
  const last = blockLastDay(run)
  const base = { weeks: run.weeks, start: run.start, last, week: null }
  if (run.draft) return { ...base, state: 'draft' }
  if (run.start && iso < run.start) return { ...base, state: 'upcoming' }
  if (last && iso > last) return { ...base, state: 'finished' }
  const week = run.start ? Math.floor(daysBetween(run.start, iso) / 7) + 1 : null
  return { ...base, state: 'live', week }
}

/** Whether a routine counts on the schedule on `iso`: always, for a day in no block; for a block's
 *  day, only while the block runs (not a draft, started, not over). */
export function routineOnSchedule(routine, iso) {
  if (!routine?.blockId) return true
  return blockState(routine, iso).state === 'live'
}

/** A day's run fields, checked, to copy onto another routine (a plan file, a merge). */
export function runFields(day) {
  const run = blockRun(day)
  return {
    ...(run.draft ? { blockDraft: true } : {}),
    ...(run.weeks ? { blockWeeks: run.weeks } : {}),
    ...(run.start ? { blockStart: run.start } : {}),
  }
}
