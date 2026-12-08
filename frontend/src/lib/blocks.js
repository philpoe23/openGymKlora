// Klora: a block is a training plan of several different days ("Strength block": Day 1 Push,
// Day 2 Pull, Day 3 Legs). Each day is a routine as the rest of the app knows it: the session it
// starts, its progression, its weekdays. A block is not a list of its own: its days carry
//   blockId: '<id>', blockName: 'Strength block'
// and are its days in the order they stand in S.routines. Keeping it on the routines means it
// syncs, merges and travels in plan files with the routines themselves, with no new list to
// reconcile, and a routine without it (an older one) is simply a day not in a block yet.
// Everything here is pure; the functions that change state take a store draft `s`.

import { uid } from './format.js'
import { deleteRoutine } from './routines.js'
import { DEFAULT_GLYPH } from './glyphs.js'
import { runFields, cleanWeeks } from './block-dates.js'
import { warmupFirst, warmupInsertAt } from './warmup.js'
import { cleanupSg } from './history.js'

export { BLOCK_WEEKS_MAX, blockRun, blockState, blockLastDay, routineOnSchedule } from './block-dates.js'

/** How long a new block runs unless it is given a length. */
export const DEFAULT_BLOCK_WEEKS = 8

export const BLOCK_NAME_MAX = 60
const cleanName = (v, fallback) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, BLOCK_NAME_MAX) : '') || fallback

/** The blocks, each with its days in order, in the order their first day stands; and the days
 *  in no block. */
export function blocksOf(routines) {
  const byId = new Map()
  const loose = []
  for (const r of routines || []) {
    if (!r) continue
    if (!r.blockId) { loose.push(r); continue }
    let b = byId.get(r.blockId)
    // A block's run (block-dates.js) is read off its first day; every change here sets it on all.
    if (!b) { b = { id: r.blockId, name: r.blockName || 'Block', days: [], ...runFields(r) }; byId.set(r.blockId, b) }
    b.days.push(r)
  }
  return { blocks: [...byId.values()], loose }
}

/** The block a routine is in and its place there (0-based), or null. */
export function blockOfRoutine(routines, routineId) {
  const r = (routines || []).find(x => x?.id === routineId)
  if (!r?.blockId) return null
  const block = blocksOf(routines).blocks.find(b => b.id === r.blockId)
  return block ? { block, index: block.days.findIndex(d => d.id === routineId) } : null
}

const newDay = (blockId, blockName, n, run = {}) => ({ id: uid(), name: 'Day ' + n, emoji: DEFAULT_GLYPH, ex: [], blockId, blockName, ...run })

/** A new block with `days` empty days (at least one), at the end. Returns the block's id. It
 *  starts as a draft of DEFAULT_BLOCK_WEEKS weeks: off the schedule until it is started. */
export function addBlock(s, name, days = 1) {
  const id = 'b' + uid()
  const blockName = cleanName(name, 'New block')
  const run = { blockDraft: true, blockWeeks: DEFAULT_BLOCK_WEEKS }
  for (let n = 1; n <= Math.max(1, days); n++) s.routines.push(newDay(id, blockName, n, run))
  return id
}

/** One more day at the end of a block. Returns the new routine, or null with no such block. */
export function addDay(s, blockId) {
  const days = s.routines.filter(r => r.blockId === blockId)
  if (!days.length) return null
  const day = newDay(blockId, days[0].blockName, days.length + 1, runFields(days[0]))
  s.routines.splice(s.routines.indexOf(days[days.length - 1]) + 1, 0, day)
  return day
}

export function renameBlock(s, blockId, name) {
  const days = s.routines.filter(r => r.blockId === blockId)
  const next = cleanName(name, days[0]?.blockName || 'Block')
  days.forEach(r => { r.blockName = next })
}

/** Swaps a day with the one before (`dir` -1) or after (+1) it in its block. */
export function moveDay(s, routineId, dir) {
  const r = s.routines.find(x => x.id === routineId)
  if (!r?.blockId) return false
  const days = s.routines.filter(x => x.blockId === r.blockId)
  const i = days.indexOf(r), j = i + dir
  if (j < 0 || j >= days.length) return false
  const a = s.routines.indexOf(days[i]), b = s.routines.indexOf(days[j])
  ;[s.routines[a], s.routines[b]] = [s.routines[b], s.routines[a]]
  return true
}

/** Deletes a block and every one of its days (deleteRoutine: weekdays, reschedules). */
export function deleteBlock(s, blockId) {
  s.routines.filter(r => r.blockId === blockId).map(r => r.id).forEach(id => deleteRoutine(s, id))
}

/** Puts a day that is in no block (or another one) at the end of a block. */
export function moveIntoBlock(s, routineId, blockId) {
  const days = s.routines.filter(r => r.blockId === blockId)
  const r = s.routines.find(x => x.id === routineId)
  if (!r || !days.length || r.blockId === blockId) return false
  s.routines.splice(s.routines.indexOf(r), 1)
  r.blockId = blockId
  r.blockName = days[0].blockName
  setRun(r, runFields(days[0]))
  s.routines.splice(s.routines.indexOf(days[days.length - 1]) + 1, 0, r)
  return true
}

/** Takes a day out of its block; it stays a day of its own, nothing else changes. */
export function takeOutOfBlock(s, routineId) {
  const r = s.routines.find(x => x.id === routineId)
  if (!r?.blockId) return false
  delete r.blockId
  delete r.blockName
  setRun(r, {})
  return true
}

const setRun = (r, run) => {
  delete r.blockDraft
  delete r.blockWeeks
  delete r.blockStart
  Object.assign(r, run)
}
const changeRun = (s, blockId, fn) => {
  const days = s.routines.filter(r => r.blockId === blockId)
  if (!days.length) return false
  const run = fn(runFields(days[0]))
  days.forEach(r => setRun(r, run))
  return true
}

/** Sets how many weeks a block runs (1..52), or none with a blank. */
export function setBlockWeeks(s, blockId, weeks) {
  const n = cleanWeeks(weeks)
  return changeRun(s, blockId, ({ blockWeeks, ...run }) => (n ? { ...run, blockWeeks: n } : run))
}

/** Takes a block out of draft: it is on the schedule from `start` (YYYY-MM-DD) for its weeks. */
export function startBlock(s, blockId, start) {
  return changeRun(s, blockId, ({ blockDraft, blockStart, ...run }) => ({ ...run, blockStart: start }))
}

/** Moves the day a started block starts on. */
export function setBlockStart(s, blockId, start) {
  return changeRun(s, blockId, ({ blockStart, ...run }) => (run.blockDraft ? run : { ...run, blockStart: start }))
}

/** Back to a draft: off the schedule again, its weekdays kept for when it starts. */
export function draftBlock(s, blockId) {
  return changeRun(s, blockId, ({ blockStart, ...run }) => ({ ...run, blockDraft: true }))
}

/** Several routines (a plan file, a program) made one block, in place on the routine objects.
 *  `run` { weeks, start } gives it a length and a start (block-dates.js). */
export function asOneBlock(routines, name, { weeks, start } = {}) {
  if (!routines?.length) return routines
  const id = 'b' + uid()
  const blockName = cleanName(name, 'Block')
  const run = runFields({ blockWeeks: weeks, blockStart: start })
  routines.forEach(r => { r.blockId = id; r.blockName = blockName; setRun(r, run) })
  return routines
}

/** "Day 2", the way a day is numbered in its block. */
export const dayLabel = index => 'Day ' + (index + 1)

/** The exercises on more than one day of a block, warm-ups aside: exercise id -> the day indexes
 *  (0-based) it is on. So a block can be built without the same lift turning up twice. */
export function blockDoubleUps(days) {
  const at = new Map()
  ;(days || []).forEach((d, i) => (d?.ex || []).forEach(e => {
    if (!e?.id || e.wu) return
    const list = at.get(e.id) || []
    if (!list.includes(i)) list.push(i)
    at.set(e.id, list)
  }))
  return new Map([...at].filter(([, list]) => list.length > 1))
}

/** Puts exercise `k` of day `fromId` on day `toId` too (or only there, with `move`): at the end of
 *  its warm-up or of its workout, as the exercise is, and in no superset in its new place.
 *  Returns false when there is nothing to send. */
export function sendExercise(s, fromId, k, toId, { move = false } = {}) {
  const from = s.routines.find(r => r.id === fromId), to = s.routines.find(r => r.id === toId)
  if (!from || !to || !from.ex?.[k] || from === to) return false
  const e = move ? from.ex.splice(k, 1)[0] : structuredClone(from.ex[k])
  delete e.sg; delete e.sgName; delete e.sgRest
  to.ex = to.ex || []
  to.ex.splice(e.wu ? warmupInsertAt(to.ex) : to.ex.length, 0, e)
  cleanupSg(from.ex); cleanupSg(to.ex)
  warmupFirst(from.ex); warmupFirst(to.ex)
  return true
}

/** Whether exercise `k` is in a superset with the one below it. */
export const linkedBelow = (ex, k) => !!(ex?.[k]?.sg && ex[k].sg === ex[k + 1]?.sg)

/** Whether exercise `k` can be made a superset with the one below: there is one, and both are
 *  warm-up or both are not. */
export const canLinkBelow = (ex, k) => !!(ex?.[k] && ex[k + 1] && !ex[k].wu === !ex[k + 1].wu)

/** Links exercise `k` and the one below into a superset (joining either's superset), or, when
 *  they already are one, cuts the link between them: those below go on as a superset of their
 *  own if there are two of them. In place; false when the two cannot be linked. */
export function toggleSupersetBelow(ex, k) {
  if (!canLinkBelow(ex, k)) return false
  const a = ex[k], b = ex[k + 1]
  if (linkedBelow(ex, k)) {
    const old = a.sg, fresh = 'sg' + uid()
    for (let j = k + 1; ex[j]?.sg === old; j++) ex[j].sg = fresh
  } else {
    const gid = a.sg || b.sg || 'sg' + uid()
    if (b.sg && b.sg !== gid) { const old = b.sg; for (let j = k + 1; ex[j]?.sg === old; j++) ex[j].sg = gid }
    a.sg = gid; b.sg = gid
  }
  cleanupSg(ex)
  return true
}
