import { describe, it, expect } from 'vitest'
import { supersetColors, supersetLetter } from './superset-colors.js'

describe('superset colours', () => {
  it('numbers groups in order of first appearance, one rack tier each', () => {
    const ex = [{ id: 'a' }, { id: 'b', sg: 'x' }, { id: 'c', sg: 'x' }, { id: 'd', sg: 'y' }, { id: 'e', sg: 'y' }, { id: 'f', sg: 'y' }]
    const c = supersetColors(ex)
    expect(c.groups.map(g => [g.letter, g.tier, g.indices])).toEqual([['A', 0, [1, 2]], ['B', 1, [3, 4, 5]]])
    expect(c.at(0)).toBeNull()
    expect(c.at(2)).toMatchObject({ letter: 'A', tier: 0, pos: 2 })
    expect(c.at(5)).toMatchObject({ letter: 'B', tier: 1, pos: 3 })
  })
  it('does not care what the ids are, only their order', () => {
    const a = supersetColors([{ sg: 'zzz' }, { sg: 'zzz' }, { sg: 'aaa' }, { sg: 'aaa' }])
    expect(a.at(0).tier).toBe(0)
    expect(a.at(2).tier).toBe(1)
  })
  it('a lone item with a stray id, or a split id, is not one superset', () => {
    const c = supersetColors([{ sg: 'g' }, { id: 'x' }, { sg: 'g' }, { sg: 'g' }])
    expect(c.at(0)).toBeNull()
    expect(c.groups).toHaveLength(1)
    expect(c.at(2)).toMatchObject({ letter: 'A', pos: 1 })
  })
  it('two different groups back to back stay apart', () => {
    const c = supersetColors([{ sg: 'a' }, { sg: 'a' }, { sg: 'b' }, { sg: 'b' }])
    expect(c.at(1).letter).toBe('A')
    expect(c.at(2).letter).toBe('B')
  })
  it('wraps the colour after six, never the letter', () => {
    const ex = Array.from({ length: 16 }, (_, i) => ({ sg: 'g' + Math.floor(i / 2) }))
    const c = supersetColors(ex)
    expect(c.groups.map(g => g.tier)).toEqual([0, 1, 2, 3, 4, 5, 0, 1])
    expect(c.groups[6].letter).toBe('G')
  })
  it('letters run on past Z', () => {
    expect(supersetLetter(0)).toBe('A')
    expect(supersetLetter(25)).toBe('Z')
    expect(supersetLetter(26)).toBe('AA')
    expect(supersetLetter(27)).toBe('AB')
  })
  it('takes junk without throwing', () => {
    expect(supersetColors(null).groups).toEqual([])
    expect(supersetColors([null, undefined, { sg: 'a' }]).at(2)).toBeNull()
  })
})
