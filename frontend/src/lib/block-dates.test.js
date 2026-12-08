import { describe, it, expect } from 'vitest'
import { blockRun, blockState, blockLastDay, routineOnSchedule, runFields, cleanWeeks } from './block-dates.js'
import { effectiveRoutineIds } from './history.js'
import { addBlock, blocksOf, setBlockWeeks, startBlock, setBlockStart, draftBlock, addDay, takeOutOfBlock, moveIntoBlock, asOneBlock, sendExercise, linkedBelow, canLinkBelow, toggleSupersetBelow } from './blocks.js'

const day = run => ({ id: 'd', blockId: 'b1', blockName: 'Strength', ex: [], ...run })

describe('a block’s run', () => {
  it('reads and checks the fields', () => {
    expect(blockRun(day({ blockDraft: true, blockWeeks: '8', blockStart: '2026-12-07' }))).toEqual({ draft: true, weeks: 8, start: '2026-12-07' })
    expect(blockRun(day({ blockWeeks: 0, blockStart: 'soon' }))).toEqual({ draft: false, weeks: null, start: null })
    expect(cleanWeeks(80)).toBe(52)
    expect(runFields(day({ blockWeeks: 4, junk: 1 }))).toEqual({ blockWeeks: 4 })
  })
  it('ends on the last day of its last week', () => {
    expect(blockLastDay({ start: '2026-12-07', weeks: 8 })).toBe('2027-01-31')
    expect(blockLastDay({ start: '2026-12-07', weeks: null })).toBe(null)
  })
  it('is a draft, upcoming, live in a given week, then finished', () => {
    const run = { blockWeeks: 8, blockStart: '2026-12-07' }
    expect(blockState(day({ ...run, blockDraft: true }), '2026-12-10').state).toBe('draft')
    expect(blockState(day(run), '2026-12-06').state).toBe('upcoming')
    expect(blockState(day(run), '2026-12-07')).toMatchObject({ state: 'live', week: 1, weeks: 8 })
    expect(blockState(day(run), '2026-12-21')).toMatchObject({ state: 'live', week: 3 })
    expect(blockState(day(run), '2027-01-31')).toMatchObject({ state: 'live', week: 8 })
    expect(blockState(day(run), '2027-02-01').state).toBe('finished')
  })
  it('leaves a block from before runs, and a day in no block, on for good', () => {
    expect(routineOnSchedule(day({}), '2030-01-01')).toBe(true)
    expect(routineOnSchedule({ id: 'x', ex: [] }, '2030-01-01')).toBe(true)
  })
})

describe('the schedule', () => {
  // 2026-12-07 is a Monday (getDay 1).
  const S = run => ({ routines: [day(run), { id: 'loose', ex: [] }], week: { 1: ['d', 'loose'] }, dayPlan: {}, queue: null })
  it('leaves a draft’s days off their weekdays', () => {
    expect(effectiveRoutineIds(S({ blockDraft: true }), '2026-12-07', '2026-12-07')).toEqual(['loose'])
  })
  it('puts them on only from the start and until the last week is over', () => {
    const run = { blockWeeks: 2, blockStart: '2026-12-14' }
    expect(effectiveRoutineIds(S(run), '2026-12-07', '2026-12-07')).toEqual(['loose'])
    expect(effectiveRoutineIds(S(run), '2026-12-14', '2026-12-14')).toEqual(['d', 'loose'])
    expect(effectiveRoutineIds(S(run), '2026-12-21', '2026-12-21')).toEqual(['d', 'loose'])
    expect(effectiveRoutineIds(S(run), '2026-12-28', '2026-12-28')).toEqual(['loose'])
  })
  it('still lets a date set to a draft’s day by hand have it', () => {
    const s = S({ blockDraft: true })
    s.dayPlan['2026-12-08'] = 'd'
    expect(effectiveRoutineIds(s, '2026-12-08', '2026-12-08')).toEqual(['d'])
  })
})

describe('changing a run', () => {
  const state = () => ({ routines: [], week: {}, dayPlan: {} })
  it('makes a new block an 8-week draft, on every day it gets', () => {
    const s = state()
    const id = addBlock(s, 'Strength', 2)
    addDay(s, id)
    expect(s.routines.map(r => [r.blockDraft, r.blockWeeks])).toEqual([[true, 8], [true, 8], [true, 8]])
    expect(blocksOf(s.routines).blocks[0]).toMatchObject({ blockDraft: true, blockWeeks: 8 })
  })
  it('starts it, moves the start, sets its length and takes it back to draft', () => {
    const s = state()
    const id = addBlock(s, 'Strength', 2)
    startBlock(s, id, '2026-12-14')
    expect(s.routines.every(r => !r.blockDraft && r.blockStart === '2026-12-14' && r.blockWeeks === 8)).toBe(true)
    setBlockStart(s, id, '2026-12-21')
    setBlockWeeks(s, id, 6)
    expect(s.routines.every(r => r.blockStart === '2026-12-21' && r.blockWeeks === 6)).toBe(true)
    draftBlock(s, id)
    expect(s.routines.every(r => r.blockDraft === true && !r.blockStart && r.blockWeeks === 6)).toBe(true)
    // A draft has no start to move.
    setBlockStart(s, id, '2027-01-04')
    expect(s.routines.some(r => r.blockStart)).toBe(false)
  })
  it('gives a day moved in the block’s run, and a day taken out none', () => {
    const s = state()
    const id = addBlock(s, 'Strength', 1)
    startBlock(s, id, '2026-12-14')
    s.routines.push({ id: 'x', name: 'Extra', ex: [] })
    moveIntoBlock(s, 'x', id)
    expect(s.routines.find(r => r.id === 'x')).toMatchObject({ blockStart: '2026-12-14', blockWeeks: 8 })
    takeOutOfBlock(s, 'x')
    expect(Object.keys(s.routines.find(r => r.id === 'x'))).toEqual(['id', 'name', 'ex'])
  })
  it('gives a program’s block its length', () => {
    const rs = asOneBlock([{ id: 'a' }, { id: 'b' }], 'Cut', { weeks: 6 })
    expect(rs.every(r => r.blockWeeks === 6 && !r.blockDraft)).toBe(true)
  })
})

describe('a run in a plan file', () => {
  it('travels with the block, and a sent program starts when the trainer said', async () => {
    const { buildPlanBundle, parsePlan, mergePlan } = await import('./plan-share.js')
    const { programBundle, programDraft, bundleStarting } = await import('./trainer.js')
    const S = { unit: 'kg', customEx: [] }
    const b = programBundle(S, { name: 'Cut', weeks: 6, days: [{ id: 'd1', name: 'Day 1', ex: [{ id: '0025', sets: 3, reps: 5 }] }] })
    expect(programDraft({ id: 'p', name: 'Cut', bundle: b }).weeks).toBe(6)
    const s = { unit: 'kg', week: {}, customEx: [], routines: [] }
    mergePlan(s, parsePlan(JSON.stringify(bundleStarting(b, '2027-01-04'))))
    expect(s.routines[0]).toMatchObject({ blockWeeks: 6, blockStart: '2027-01-04' })
    expect(buildPlanBundle(s, '').routines[0]).toMatchObject({ blockWeeks: 6, blockStart: '2027-01-04' })
  })
})

describe('building a block', () => {
  it('finds the exercises on more than one day, warm-ups aside', async () => {
    const { blockDoubleUps } = await import('./blocks.js')
    const days = [{ ex: [{ id: 'a' }, { id: 'w', wu: true }, { id: 'b' }] }, { ex: [{ id: 'a' }, { id: 'w', wu: true }] }, { ex: [{ id: 'c' }, { id: 'a' }, { id: 'a' }] }]
    expect([...blockDoubleUps(days)]).toEqual([['a', [0, 1, 2]]])
  })
  it('puts a staff day on one weekday only', async () => {
    const { setRoutineWeekday } = await import('./routines.js')
    const s = { routines: [{ id: 'd' }, { id: 'e' }], week: { 1: ['d', 'e'], 3: ['d'] } }
    expect(setRoutineWeekday(s, 'd', 5)).toBe(true)
    expect(s.week).toEqual({ 1: ['e'], 5: ['d'] })
    expect(setRoutineWeekday(s, 'd', 5)).toBe(false)
    expect(s.week).toEqual({ 1: ['e'] })
  })
})

describe('an exercise on the board', () => {
  const state = () => ({ routines: [
    { id: 'a', blockId: 'b', ex: [{ id: 'wu1', wu: true }, { id: 'x', sg: 'g' }, { id: 'y', sg: 'g' }, { id: 'z' }] },
    { id: 'b', blockId: 'b', ex: [{ id: 'wu2', wu: true }, { id: 'q' }] },
  ] })
  it('is copied to another day, out of its superset, a warm-up among the warm-ups', () => {
    const s = state()
    expect(sendExercise(s, 'a', 1, 'b')).toBe(true)
    expect(s.routines[1].ex.map(e => e.id)).toEqual(['wu2', 'q', 'x'])
    expect(s.routines[1].ex[2].sg).toBeUndefined()
    expect(s.routines[0].ex[1].sg).toBe('g')
    sendExercise(s, 'a', 0, 'b')
    expect(s.routines[1].ex.map(e => e.id)).toEqual(['wu2', 'wu1', 'q', 'x'])
  })
  it('is moved, and the superset it leaves with one member is undone', () => {
    const s = state()
    sendExercise(s, 'a', 1, 'b', { move: true })
    expect(s.routines[0].ex.map(e => e.id)).toEqual(['wu1', 'y', 'z'])
    expect(s.routines[0].ex[1].sg).toBeUndefined()
    expect(sendExercise(s, 'a', 9, 'b')).toBe(false)
  })
  it('is linked with the one below, and unlinked again', () => {
    const ex = state().routines[0].ex
    expect(linkedBelow(ex, 1)).toBe(true)
    toggleSupersetBelow(ex, 2)
    expect(ex.slice(1).map(e => e.sg)).toEqual(['g', 'g', 'g'])
    toggleSupersetBelow(ex, 1)
    expect(ex[1].sg).toBeUndefined()
    expect(ex[2].sg).toBeTruthy()
    expect(ex[2].sg).toBe(ex[3].sg)
    expect(canLinkBelow(ex, 0)).toBe(false)
    expect(toggleSupersetBelow(ex, 0)).toBe(false)
    expect(canLinkBelow(ex, 3)).toBe(false)
  })
})
