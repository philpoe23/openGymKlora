import { describe, expect, it } from 'vitest'
import { DAY_LINES, ANY_LINES } from './greetings-data.js'
import { greetingFor } from './greetings.js'

describe('greetings', () => {
  it('has 250 lines, 25 per weekday and 75 for any day, none repeated', () => {
    for (let d = 0; d < 7; d++) expect(DAY_LINES[d]).toHaveLength(25)
    expect(ANY_LINES).toHaveLength(75)
    const all = [...Object.values(DAY_LINES).flat(), ...ANY_LINES]
    expect(new Set(all).size).toBe(250)
  })
  it('a weekday line only ever shows on its own day', () => {
    for (let i = 0; i < 400; i++) {
      const date = new Date(2026, 0, 1 + i)
      const line = greetingFor(date, 'u1')
      const own = DAY_LINES[date.getDay()].includes(line)
      expect(own || ANY_LINES.includes(line)).toBe(true)
    }
  })
  it('the same all day for one person, varied across days and people', () => {
    expect(greetingFor(new Date(2026, 11, 7, 8), 'u1')).toBe(greetingFor(new Date(2026, 11, 7, 21), 'u1'))
    const week = new Set(Array.from({ length: 14 }, (_, i) => greetingFor(new Date(2026, 11, 1 + i), 'u1')))
    expect(week.size).toBeGreaterThan(10)
    const people = new Set(['a', 'b', 'c', 'd', 'e', 'f'].map(p => greetingFor(new Date(2026, 11, 7), p)))
    expect(people.size).toBeGreaterThan(2)
  })
})
