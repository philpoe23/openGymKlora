import { describe, expect, it } from 'vitest'
import { estimateWorkings, estimate1RM } from './onerm.js'

describe('estimateWorkings: the 1RM estimate written out', () => {
  it('one formula: the numbers put in, and the same answer as the estimate', () => {
    const w = estimateWorkings(100, 5, 'epley')
    expect(w.kind).toBe('formula')
    expect(w.steps).toEqual([{ name: 'Epley', expr: '100 × (1 + 5 ÷ 30)', value: 116.7 }])
    expect(w.result).toBe(estimate1RM(100, 5, 'epley'))
  })
  it('the blend: every formula and the RIR table, shares adding to 100%', () => {
    const w = estimateWorkings(80, 8, 'weighted')
    expect(w.kind).toBe('blend')
    expect(w.steps).toHaveLength(8)
    expect(w.steps.reduce((a, s) => a + s.share, 0)).toBeCloseTo(100, 0)
    const avg = w.steps.reduce((a, s) => a + s.value * s.share, 0) / 100
    expect(Math.abs(avg - w.result)).toBeLessThan(0.3)
  })
  it('a single rep is the measurement; past the cap there is nothing to show', () => {
    expect(estimateWorkings(120, 1, 'epley')).toEqual({ kind: 'measured', steps: [], result: 120 })
    expect(estimateWorkings(50, 20, 'epley')).toBeNull()
  })
})
