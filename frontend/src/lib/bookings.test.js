import { describe, expect, it } from 'vitest'
import { localStart, dayKey, groupByDay, bookingSummary } from './bookings.js'

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime()
const NOW = at(7, 12)

describe('bookings helpers', () => {
  it('reads a local date and time, and refuses what is not one', () => {
    expect(localStart('2026-12-08', '09:30')).toBe(at(8, 9, 30))
    expect(localStart('2026-12-08', '25:00')).toBeNaN()
    expect(localStart('', '09:00')).toBeNaN()
    expect(dayKey(at(8, 23, 59))).toBe('2026-12-08')
  })
  it('groups by day, upcoming soonest first and past latest first; a running slot is upcoming', () => {
    const slots = [
      { id: 'c', start: at(9, 8), minutes: 60 },
      { id: 'a', start: at(7, 11, 30), minutes: 60 },   // runs until 12:30: still on
      { id: 'b', start: at(9, 7), minutes: 60 },
      { id: 'p', start: at(6, 9), minutes: 60 }
    ]
    expect(groupByDay(slots, NOW).map(g => [g.day, g.slots.map(s => s.id)])).toEqual([['2026-12-07', ['a']], ['2026-12-09', ['b', 'c']]])
    expect(groupByDay(slots, NOW, 'past').map(g => g.slots.map(s => s.id))).toEqual([['p']])
  })
  it('counts booked and open slots ahead, and bookings this week', () => {
    const slots = [
      { start: at(8, 9), minutes: 60, client: 'sam' },
      { start: at(20, 9), minutes: 60, client: 'sam' },
      { start: at(8, 10), minutes: 60, client: null },
      { start: at(6, 9), minutes: 60, client: 'sam' }
    ]
    expect(bookingSummary(slots, NOW)).toEqual({ booked: 2, open: 1, thisWeek: 1 })
  })
})
