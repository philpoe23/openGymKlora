import { describe, it, expect } from 'vitest'
import { routineDays, toggleRoutineDay } from './routines.js'

const state = () => ({ routines: [{ id: 'a', ex: [] }, { id: 'b', ex: [] }], week: { 1: ['a'], 3: 'b', 5: ['a', 'b'] } })

describe('routineDays', () => {
  it('reads list and legacy single-id days alike', () => {
    expect(routineDays(state(), 'a')).toEqual([1, 5])
    expect(routineDays(state(), 'b')).toEqual([3, 5])
    expect(routineDays({}, 'a')).toEqual([])
  })
})

describe('toggleRoutineDay', () => {
  it('adds the routine beside what is already on the day', () => {
    const s = state()
    expect(toggleRoutineDay(s, 'a', 3)).toBe(true)
    expect(s.week[3]).toEqual(['b', 'a'])
  })
  it('takes it off and leaves the others', () => {
    const s = state()
    expect(toggleRoutineDay(s, 'a', 5)).toBe(false)
    expect(s.week[5]).toEqual(['b'])
  })
  it('drops a day that ends up empty', () => {
    const s = state()
    toggleRoutineDay(s, 'a', 1)
    expect(1 in s.week).toBe(false)
  })
  it('puts a routine on an empty day, with no week at all yet', () => {
    const s = { routines: [{ id: 'a', ex: [] }] }
    toggleRoutineDay(s, 'a', 0)
    expect(s.week).toEqual({ 0: ['a'] })
  })
  it('ignores a routine that does not exist or a day that is not one', () => {
    const s = state()
    expect(toggleRoutineDay(s, 'zz', 2)).toBe(false)
    expect(toggleRoutineDay(s, 'a', 7)).toBe(false)
    expect(s.week).toEqual(state().week)
  })
})
