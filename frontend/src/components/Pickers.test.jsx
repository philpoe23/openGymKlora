// @vitest-environment happy-dom
import React, { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { Dropdown, DatePicker, monthGrid, timeOptions } from './Pickers.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const roots = []
const mount = el => { const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host); roots.push({ root, host }); act(() => root.render(el)); return host }
afterEach(() => act(() => roots.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() })))

function Harness({ initial, Comp, ...rest }) {
  const [v, setV] = useState(initial)
  return <><Comp value={v} onChange={setV} {...rest} /><output>{String(v)}</output></>
}

describe('Pickers', () => {
  it('monthGrid lays a month out in whole weeks from the chosen first day', () => {
    const g = monthGrid(2026, 11, 1)   // December 2026 starts on a Tuesday
    expect(g.length % 7).toBe(0)
    expect(g[0]).toBeNull()
    expect(g[1].getDate()).toBe(1)
    expect(g.filter(Boolean)).toHaveLength(31)
  })
  it('timeOptions steps through the day', () => {
    const t = timeOptions(6, 7, 30)
    expect(t.map(o => o.value)).toEqual(['06:00', '06:30', '07:00'])
  })
  it('the dropdown opens a themed list, picks by click and by keyboard', () => {
    const opts = [{ value: 0, label: 'Once' }, { value: 1, label: 'Weekly' }, { value: 2, label: 'Fortnightly' }]
    const host = mount(<Harness Comp={Dropdown} initial={0} options={opts} label="Repeat" />)
    const btn = host.querySelector('.pk-btn')
    act(() => btn.click())
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(3)
    act(() => host.querySelectorAll('[role="option"]')[1].click())
    expect(host.querySelector('output').textContent).toBe('1')
    expect(host.querySelector('[role="listbox"]')).toBeNull()
    act(() => btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    act(() => btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    act(() => btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(host.querySelector('output').textContent).toBe('2')
  })
  it('the date picker refuses days before min and picks a day', () => {
    const host = mount(<Harness Comp={DatePicker} initial="2026-12-08" min="2026-12-07" label="Date" />)
    act(() => host.querySelector('.pk-btn').click())
    const day = n => [...host.querySelectorAll('.pk-day')].find(b => b.textContent === String(n))
    expect(day(6).disabled).toBe(true)
    act(() => day(10).click())
    expect(host.querySelector('output').textContent).toBe('2026-12-10')
  })
})
