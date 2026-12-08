import { describe, it, expect } from 'vitest'
import { weekFromPins, pinsFromWeek, weekFromChosenDays, cleanSchedule, weekRows } from './schedule.js'
import { MONDAY, SUNDAY } from './format.js'

describe('a program\'s schedule', () => {
  it('pins program days to weekdays, keeping the program order on a shared day', () => {
    const week = weekFromPins(['a', 'b', 'c'], { a: [1, 4], b: [3], c: [1] })
    expect(week).toEqual({ 1: ['a', 'c'], 4: ['a'], 3: ['b'] })
    expect(pinsFromWeek(week)).toEqual({ a: [1, 4], c: [1], b: [3] })
  })
  it('ignores days that are no weekday and repeats', () => {
    expect(weekFromPins(['a'], { a: [1, 1, 7, -1, 'x'] })).toEqual({ 1: ['a'] })
    expect(weekFromPins(['a'], { zzz: [1] })).toEqual({})
  })
  it('puts program days on the chosen weekdays in week order, round again when short', () => {
    expect(weekFromChosenDays(['A', 'B'], [5, 1, 3], MONDAY)).toEqual({ 1: ['A'], 3: ['B'], 5: ['A'] })
    expect(weekFromChosenDays(['A', 'B', 'C'], [2, 4], MONDAY)).toEqual({ 2: ['A'], 4: ['B'] })
  })
  it('starts the round on the client\'s own first weekday', () => {
    // Sunday start: Sunday comes before Monday.
    expect(weekFromChosenDays(['A', 'B'], [0, 1], SUNDAY)).toEqual({ 0: ['A'], 1: ['B'] })
    expect(weekFromChosenDays(['A', 'B'], [0, 1], MONDAY)).toEqual({ 1: ['A'], 0: ['B'] })
  })
  it('makes no week out of nothing', () => {
    expect(weekFromChosenDays([], [1, 2])).toEqual({})
    expect(weekFromChosenDays(['A'], [])).toEqual({})
  })
  it('sends a schedule only when there is one', () => {
    expect(cleanSchedule('none')).toBeNull()
    expect(cleanSchedule('perWeek', { perWeek: 3 })).toEqual({ mode: 'perWeek', days: 3 })
    expect(cleanSchedule('perWeek', { perWeek: 0 })).toBeNull()
    expect(cleanSchedule('perWeek', { perWeek: 8 })).toBeNull()
    expect(cleanSchedule('days', { routineIds: ['a'], pins: {} })).toBeNull()
    expect(cleanSchedule('days', { routineIds: ['a', 'b'], pins: { a: [1], b: [4] } })).toEqual({ mode: 'days', week: { 1: ['a'], 4: ['b'] } })
  })
  it('lists the week in display order', () => {
    expect(weekRows({ 0: ['a'], 1: ['b'], 3: [] }, MONDAY)).toEqual([{ day: 1, ids: ['b'] }, { day: 0, ids: ['a'] }])
    expect(weekRows({ 0: ['a'], 1: ['b'] }, SUNDAY).map(r => r.day)).toEqual([0, 1])
  })
})
