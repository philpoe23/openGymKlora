import { describe, it, expect } from 'vitest'
import { isWarmupExercise, warmupFirst, warmupInsertAt, asWarmupConfig, asWorkConfig, warmupSetsOf, warmupCount } from './warmup.js'

describe('warmupFirst', () => {
  it('puts the warm-up exercises on top, each group keeping its order', () => {
    const ex = [{ id: 'bench' }, { id: 'bike', wu: true }, { id: 'row' }, { id: 'bands', wu: true }]
    expect(warmupFirst(ex).map(e => e.id)).toEqual(['bike', 'bands', 'bench', 'row'])
  })
  it('works in place and returns the same array', () => {
    const ex = [{ id: 'a' }, { id: 'b', wu: true }]
    expect(warmupFirst(ex)).toBe(ex)
  })
  it('cuts a superset that would straddle the warm-up and the workout', () => {
    const ex = [{ id: 'bands', wu: true, sg: 'g1', sgName: 'Pair' }, { id: 'bench', sg: 'g1' }, { id: 'curl', sg: 'g2' }, { id: 'pushdown', sg: 'g2' }]
    const out = warmupFirst(ex)
    expect(out[0]).toEqual({ id: 'bands', wu: true })
    expect(out[1]).toEqual({ id: 'bench' })
    expect(out[2].sg).toBe('g2')
    expect(out[3].sg).toBe('g2')
  })
  it('keeps a superset inside the warm-up', () => {
    const ex = [{ id: 'bench' }, { id: 'a', wu: true, sg: 'w' }, { id: 'b', wu: true, sg: 'w' }]
    expect(warmupFirst(ex).map(e => [e.id, e.sg])).toEqual([['a', 'w'], ['b', 'w'], ['bench', undefined]])
  })
  it('leaves a routine without a warm-up alone', () => {
    const ex = [{ id: 'a' }, { id: 'b' }]
    expect(warmupFirst(ex)).toEqual([{ id: 'a' }, { id: 'b' }])
  })
})

describe('the warm-up flag on a config', () => {
  it('is set, and drops the ramp a warm-up exercise has no use for', () => {
    expect(asWarmupConfig({ id: 'bike', sets: 1, min: 5, warmupSets: 2, warmupRestSec: 60 })).toEqual({ id: 'bike', sets: 1, min: 5, wu: true })
  })
  it('comes off again', () => {
    expect(asWorkConfig({ id: 'bike', sets: 1, wu: true })).toEqual({ id: 'bike', sets: 1 })
  })
  it('reads only a real true', () => {
    expect(isWarmupExercise({ wu: true })).toBe(true)
    expect(isWarmupExercise({ wu: 'yes' })).toBe(false)
    expect(isWarmupExercise(null)).toBe(false)
  })
  it('places a new warm-up exercise after the last one', () => {
    expect(warmupInsertAt([{ wu: true }, { wu: true }, {}])).toBe(2)
    expect(warmupInsertAt([])).toBe(0)
  })
})

describe('warm-up sets in a session', () => {
  it('marks every set a warm-up set', () => {
    expect(warmupSetsOf([{ w: 20, r: 10 }, { w: 20, r: 10, phase: 'work' }])).toEqual([{ w: 20, r: 10, phase: 'warmup' }, { w: 20, r: 10, phase: 'warmup' }])
  })
  it('counts the warm-up entries', () => {
    expect(warmupCount([{ wu: true }, {}, { wu: true }])).toBe(2)
  })
})

describe('a warm-up exercise in a session (session-start)', () => {
  it('builds warm-up sets only, with no prescription, and stays out of progression', async () => {
    const { buildSessionEntries } = await import('./session-start.js')
    const st = { unit: 'kg', workouts: [], routines: [], customEx: [] }
    const r = { id: 'r1', ex: [{ id: '0025', sets: 2, reps: 10, weight: 20, wu: true, warmupSets: 2 }, { id: '0025', sets: 3, reps: 5, weight: 60 }] }
    const [warm, work] = buildSessionEntries(st, r)
    expect(warm.wu).toBe(true)
    expect(warm.noProg).toBe(true)
    expect(warm.plan.kind).toBe('off')
    expect(warm.sets).toHaveLength(2)
    expect(warm.sets.every(s => s.phase === 'warmup')).toBe(true)
    expect(work.wu).toBeUndefined()
    expect(work.sets.some(s => s.phase !== 'warmup')).toBe(true)
  })
})

describe('a warm-up exercise in a shared plan or a program (plan-share)', () => {
  it('stays a warm-up exercise out and back in', async () => {
    const { buildPlanBundle, parsePlan, mergePlan } = await import('./plan-share.js')
    const S = { unit: 'kg', week: {}, customEx: [], routines: [{ id: 'r1', name: 'Upper', ex: [{ id: '0025', sets: 2, reps: 10, wu: true }, { id: '0025', sets: 3, reps: 5 }] }] }
    const bundle = buildPlanBundle(S, 'Plan')
    expect(bundle.routines[0].ex.map(e => e.wu === true)).toEqual([true, false])
    const s = { unit: 'kg', routines: [], week: {}, customEx: [] }
    mergePlan(s, parsePlan(JSON.stringify(bundle)))
    expect(s.routines[0].ex.map(e => e.wu === true)).toEqual([true, false])
  })
})
