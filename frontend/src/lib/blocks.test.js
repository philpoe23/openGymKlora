import { describe, it, expect } from 'vitest'
import { blocksOf, blockOfRoutine, addBlock, addDay, renameBlock, moveDay, deleteBlock, moveIntoBlock, takeOutOfBlock, asOneBlock, dayLabel } from './blocks.js'

const state = () => ({
  routines: [
    { id: 'p', name: 'Push', ex: [], blockId: 'b1', blockName: 'Strength' },
    { id: 'old', name: 'Old routine', ex: [] },
    { id: 'q', name: 'Pull', ex: [], blockId: 'b1', blockName: 'Strength' },
    { id: 'c', name: 'Conditioning', ex: [], blockId: 'b2', blockName: 'Engine' },
  ],
  week: { 1: ['p'], 3: ['q', 'c'] }, dayPlan: { '2026-12-08': 'q' },
})

describe('blocksOf', () => {
  it('groups the days by block in the order they stand, and keeps the loose days apart', () => {
    const { blocks, loose } = blocksOf(state().routines)
    expect(blocks.map(b => [b.id, b.name, b.days.map(d => d.id)])).toEqual([['b1', 'Strength', ['p', 'q']], ['b2', 'Engine', ['c']]])
    expect(loose.map(r => r.id)).toEqual(['old'])
  })
  it('finds a day’s block and place', () => {
    expect(blockOfRoutine(state().routines, 'q')).toMatchObject({ index: 1, block: { id: 'b1' } })
    expect(blockOfRoutine(state().routines, 'old')).toBe(null)
  })
})

describe('changing blocks', () => {
  it('makes a new block with its first days, named, at the end', () => {
    const s = state()
    const id = addBlock(s, '  Hypertrophy  ', 3)
    const b = blocksOf(s.routines).blocks.find(x => x.id === id)
    expect(b.name).toBe('Hypertrophy')
    expect(b.days.map(d => d.name)).toEqual(['Day 1', 'Day 2', 'Day 3'])
    expect(b.days.every(d => Array.isArray(d.ex) && d.ex.length === 0)).toBe(true)
  })
  it('names a block left blank', () => {
    const s = state()
    const id = addBlock(s, '   ')
    expect(blocksOf(s.routines).blocks.find(x => x.id === id).name).toBe('New block')
  })
  it('adds a day right after the block’s last one', () => {
    const s = state()
    const d = addDay(s, 'b1')
    expect(d.name).toBe('Day 3')
    expect(s.routines.map(r => r.id)).toEqual(['p', 'old', 'q', d.id, 'c'])
    expect(addDay(s, 'nope')).toBe(null)
  })
  it('renames every day’s block', () => {
    const s = state()
    renameBlock(s, 'b1', 'Peaking')
    expect(s.routines.filter(r => r.blockId === 'b1').map(r => r.blockName)).toEqual(['Peaking', 'Peaking'])
  })
  it('moves a day within its block only', () => {
    const s = state()
    expect(moveDay(s, 'q', -1)).toBe(true)
    expect(blocksOf(s.routines).blocks[0].days.map(d => d.id)).toEqual(['q', 'p'])
    expect(moveDay(s, 'q', -1)).toBe(false)
    expect(moveDay(s, 'old', 1)).toBe(false)
  })
  it('deletes a block with its days, off the weekdays and reschedules too', () => {
    const s = state()
    deleteBlock(s, 'b1')
    expect(s.routines.map(r => r.id)).toEqual(['old', 'c'])
    expect(s.week).toEqual({ 3: ['c'] })
    expect(s.dayPlan).toEqual({})
  })
  it('moves a loose day into a block, at its end, and back out', () => {
    const s = state()
    expect(moveIntoBlock(s, 'old', 'b1')).toBe(true)
    expect(blocksOf(s.routines).blocks[0].days.map(d => d.id)).toEqual(['p', 'q', 'old'])
    expect(s.routines.find(r => r.id === 'old').blockName).toBe('Strength')
    expect(takeOutOfBlock(s, 'old')).toBe(true)
    expect(blocksOf(s.routines).loose.map(r => r.id)).toEqual(['old'])
  })
  it('makes a plan file’s routines one block', () => {
    const rs = asOneBlock([{ id: 'a' }, { id: 'b' }], 'From Chloe')
    expect(new Set(rs.map(r => r.blockId)).size).toBe(1)
    expect(rs.every(r => r.blockName === 'From Chloe')).toBe(true)
  })
  it('numbers the days from one', () => {
    expect(dayLabel(0)).toBe('Day 1')
  })
})

describe('a block in a plan file or a program', () => {
  it('arrives as one block of its own, under a fresh id', async () => {
    const { buildPlanBundle, parsePlan, mergePlan } = await import('./plan-share.js')
    const S = { unit: 'kg', week: {}, customEx: [], routines: [
      { id: 'p', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5 }], blockId: 'b1', blockName: 'Strength' },
      { id: 'q', name: 'Pull', ex: [{ id: '0025', sets: 3, reps: 5 }], blockId: 'b1', blockName: 'Strength' },
    ] }
    const s = { unit: 'kg', week: {}, customEx: [], routines: [{ id: 'mine', name: 'Mine', ex: [], blockId: 'b1', blockName: 'Mine' }] }
    mergePlan(s, parsePlan(JSON.stringify(buildPlanBundle(S, 'Plan'))))
    const { blocks } = blocksOf(s.routines)
    expect(blocks.map(b => [b.name, b.days.length])).toEqual([['Mine', 1], ['Strength', 2]])
  })
  it('a program’s days are one block named after it', async () => {
    const { programBundle } = await import('./trainer.js')
    const b = programBundle({ unit: 'kg', customEx: [] }, { name: 'Summer cut', days: [{ id: 'd1', name: 'Day 1', ex: [] }, { id: 'd2', name: 'Day 2', ex: [] }] })
    expect(new Set(b.routines.map(r => r.blockId)).size).toBe(1)
    expect(b.routines.every(r => r.blockName === 'Summer cut')).toBe(true)
  })
})
