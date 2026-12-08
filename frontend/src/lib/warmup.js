// Klora: a routine's warm-up is exercises like any other, at the top of its exercise list and
// flagged `wu: true` on the routine's exercise config. In a session they come first, and every
// set they build is a warm-up set (phase 'warmup', lib/workout-model.js), so they are logged and
// ticked like the rest but never count toward volume, records or progression: everything that
// reads a workout back already leaves warm-up rows out. The Flutter app reads the same flag
// (app/lib/engine/warmup.dart); keep the two in step.

/** Whether a routine exercise config (or a session entry) is part of the warm-up. */
export const isWarmupExercise = cfg => cfg?.wu === true

/**
 * The warm-up exercises first, then the rest, each group in its own order, in place. A superset
 * cannot straddle the two: a link between a warm-up exercise and a working one is cut. Returns
 * the array.
 */
export function warmupFirst(ex) {
  if (!Array.isArray(ex)) return ex
  const warm = ex.filter(isWarmupExercise)
  const work = ex.filter(e => !isWarmupExercise(e))
  const mixed = new Set(warm.map(e => e.sg).filter(g => g && work.some(w => w.sg === g)))
  ex.splice(0, ex.length, ...warm, ...work)
  if (mixed.size) for (const e of ex) if (mixed.has(e.sg)) { delete e.sg; delete e.sgName; delete e.sgRest }
  return ex
}

/** The index a new warm-up exercise goes in at: right after the last one there is. */
export const warmupInsertAt = ex => (ex || []).filter(isWarmupExercise).length

/** A config made a warm-up exercise: flagged, and without a warm-up ramp of its own (every set
 *  of it is warm-up already). */
export function asWarmupConfig(cfg) {
  const { warmupSets, warmupRestSec, ...rest } = cfg || {}
  return { ...rest, wu: true }
}

/** A config taken back out of the warm-up. */
export function asWorkConfig(cfg) {
  const { wu, ...rest } = cfg || {}
  return rest
}

/** Every set of a built warm-up entry marked as a warm-up set; anything else left as it is. */
export const warmupSetsOf = sets => (sets || []).map(s => ({ ...s, phase: 'warmup' }))

/** How many of a session's entries are warm-up, so the screen can label the block. */
export const warmupCount = entries => (entries || []).filter(isWarmupExercise).length
