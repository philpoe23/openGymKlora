import { describe, it, expect } from 'vitest'
import { goalProgress, goalTarget, goalTargetText, goalBestText, sortedGoals, parseHold, parseMinutes } from './goals.js'

const set = (w, r, extra = {}) => ({ w, r, done: true, ...extra })
const wk = (d, id, sets, target) => ({ d, entries: [{ id, sets, ...(target ? { target } : {}) }] })

describe('a lift goal', () => {
  const goal = { kind: 'lift', ex: 'bench', w: 100, r: 3, unit: 'kg' }
  it('counts the heaviest set of at least its reps, and when it was first done', () => {
    const ws = [wk('2026-11-01', 'bench', [set(90, 3), set(95, 2)]), wk('2026-11-08', 'bench', [set(100, 3)]), wk('2026-11-15', 'bench', [set(102.5, 3)])]
    const p = goalProgress(goal, ws, 'kg')
    expect(p).toMatchObject({ best: 102.5, pct: 1, done: true, doneOn: '2026-11-08', sessions: 3 })
  })
  it('leaves out warm-up sets, sets not finished and other exercises', () => {
    const ws = [wk('2026-11-01', 'bench', [set(120, 5, { phase: 'warmup' }), { w: 120, r: 5 }, set(80, 5)]), wk('2026-11-02', 'squat', [set(140, 5)])]
    expect(goalProgress(goal, ws, 'kg')).toMatchObject({ best: 80, done: false, pct: 0.8 })
  })
  it('with no set of enough reps yet, shows the heaviest weight moved, under 90%', () => {
    const p = goalProgress(goal, [wk('2026-11-01', 'bench', [set(99, 1)])], 'kg')
    expect(p.best).toBe(null)
    expect(p.pct).toBe(0.9)
  })
  it('reads a goal set in kg against a profile in lb', () => {
    expect(goalTarget({ kind: 'lift', w: 100, unit: 'kg' }, 'lb')).toBe(220.5)
    expect(goalTargetText({ kind: 'lift', w: 100, r: 1, unit: 'kg' }, 'lb')).toBe('220.5 lb')
  })
  it('counts each side of a per-side set it finished', () => {
    const s = { sides: { L: { w: 30, r: 3, done: true }, R: { w: 32, r: 3, done: false } }, w: 30, r: 3, done: true }
    expect(goalProgress({ kind: 'lift', ex: 'row', w: 30, r: 3, unit: 'kg' }, [wk('2026-11-01', 'row', [s])], 'kg').best).toBe(30)
  })
  it('has nothing to show before any session', () => {
    expect(goalProgress(goal, [], 'kg')).toEqual({ best: null, pct: 0, done: false, doneOn: null, sessions: 0 })
    expect(goalBestText(goal, goalProgress(goal, [], 'kg'), 'kg')).toBe(null)
  })
})

describe('reps and hold goals', () => {
  it('most reps in one set', () => {
    const p = goalProgress({ kind: 'reps', ex: 'pullup', r: 15 }, [wk('2026-11-01', 'pullup', [{ r: 9, done: true }, { r: 12, done: true }])])
    expect(p).toMatchObject({ best: 12, pct: 0.8, done: false })
    expect(goalBestText({ kind: 'reps', r: 15 }, p)).toBe('Best 12 reps')
  })
  it('longest timed set', () => {
    const g = { kind: 'hold', ex: 'plank', sec: 180 }
    const p = goalProgress(g, [wk('2026-11-01', 'plank', [{ sec: 90, done: true }, { sec: 185, done: true }], { mode: 'time' })])
    expect(p).toMatchObject({ best: 185, done: true, doneOn: '2026-11-01' })
    expect(goalTargetText(g)).toBe('3:00')
    expect(goalBestText(g, p)).toBe('Best 3:05')
  })
})

describe('a cardio goal', () => {
  const run = (d, min, speed) => wk(d, 'run', [{ min, speed, done: true }], { mode: 'cardio' })
  it('distance only: the longest run', () => {
    const g = { kind: 'cardio', ex: 'run', km: 5 }
    expect(goalProgress(g, [run('2026-11-01', 20, 9)])).toMatchObject({ pct: 0.6, done: false, longest: 3 })
    expect(goalProgress(g, [run('2026-11-01', 20, 9), run('2026-11-05', 30, 10)])).toMatchObject({ pct: 1, done: true, doneOn: '2026-11-05' })
  })
  it('distance in a time: the best pace over the full distance', () => {
    const g = { kind: 'cardio', ex: 'run', km: 5, min: 25 }   // 12 km/h
    const short = goalProgress(g, [run('2026-11-01', 15, 10)])  // 2.5 km
    expect(short).toMatchObject({ best: null, pct: 0.25, done: false })
    expect(goalBestText(g, short)).toBe('Longest 2.5 km so far')
    const slow = goalProgress(g, [run('2026-11-01', 30, 10)])   // 5 km at 10 km/h: 30:00
    expect(slow.pct).toBeCloseTo(10 / 12)
    expect(goalBestText(g, slow)).toBe('Best 5 km in 30:00')
    expect(goalProgress(g, [run('2026-11-01', 30, 10), run('2026-11-09', 25, 12)])).toMatchObject({ done: true, doneOn: '2026-11-09' })
    expect(goalTargetText(g)).toBe('5 km in 25:00')
  })
})

describe('listing goals', () => {
  it('open ones first by due date then closest to done, then the ones reached, newest first', () => {
    const ws = [wk('2026-11-01', 'a', [{ r: 10, done: true }]), wk('2026-11-03', 'b', [{ r: 10, done: true }])]
    const goals = [
      { id: 'far', kind: 'reps', ex: 'a', r: 40 }, { id: 'near', kind: 'reps', ex: 'a', r: 20 },
      { id: 'due', kind: 'reps', ex: 'a', r: 100, due: '2027-01-01' },
      { id: 'old', kind: 'reps', ex: 'a', r: 5 }, { id: 'new', kind: 'reps', ex: 'b', r: 5 },
    ]
    expect(sortedGoals(goals, ws).map(x => x.goal.id)).toEqual(['due', 'near', 'far', 'new', 'old'])
  })
})

describe('typing a time', () => {
  it('reads minutes:seconds or plain numbers', () => {
    expect(parseHold('1:30')).toBe(90)
    expect(parseHold('45')).toBe(45)
    expect(parseHold('1:75')).toBe(null)
    expect(parseMinutes('25:30')).toBe(25.5)
    expect(parseMinutes('22.5')).toBe(22.5)
    expect(parseMinutes('0')).toBe(null)
  })
})
