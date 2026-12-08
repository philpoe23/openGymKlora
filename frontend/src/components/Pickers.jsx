import { useEffect, useId, useRef, useState } from 'react'
import Icon from './Icon.jsx'

/* Klora's own dropdown and date picker, in place of the browser's: the native <select> list and
   calendar ignore the theme (a white system list on a plum page). Both are a button that opens a
   small panel under it; keyboard and screen readers get the listbox / dialog roles they expect. */

function usePopover() {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const away = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const esc = e => { if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector('.pk-btn')?.focus() } }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  return { open, setOpen, ref }
}

/** A themed select. `options` [{ value, label }]. */
export function Dropdown({ value, options, onChange, label, className = '' }) {
  const { open, setOpen, ref } = usePopover()
  const id = useId()
  const cur = options.find(o => o.value === value) || options[0]
  const [hi, setHi] = useState(0)
  const listRef = useRef(null)
  useEffect(() => {
    if (!open) return
    const i = Math.max(0, options.findIndex(o => o.value === value))
    setHi(i)
    requestAnimationFrame(() => listRef.current?.children[i]?.scrollIntoView({ block: 'nearest' }))
  }, [open])
  const pick = o => { onChange(o.value); setOpen(false) }
  const key = e => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen(true); return }
    if (!open) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(options.length - 1, h + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(0, h - 1)) }
    else if (e.key === 'Home') { e.preventDefault(); setHi(0) }
    else if (e.key === 'End') { e.preventDefault(); setHi(options.length - 1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(options[hi]) }
    else if (e.key === 'Tab') setOpen(false)
  }
  useEffect(() => { if (open) listRef.current?.children[hi]?.scrollIntoView({ block: 'nearest' }) }, [hi, open])
  return <div className={'pk ' + className} ref={ref}>
    <button type="button" className={'pk-btn input' + (open ? ' open' : '')} aria-haspopup="listbox" aria-expanded={open}
      aria-label={label ? `${label}: ${cur?.label ?? ''}` : undefined} aria-controls={id} onClick={() => setOpen(v => !v)} onKeyDown={key}>
      <span className="pk-val">{cur?.label}</span><Icon name="chevronDown" />
    </button>
    {open && <ul className="pk-pop pk-list" role="listbox" id={id} ref={listRef} aria-label={label}>
      {options.map((o, i) => <li key={String(o.value)} role="option" aria-selected={o.value === value}
        className={(o.value === value ? 'sel ' : '') + (i === hi ? 'hi' : '')}
        onPointerEnter={() => setHi(i)} onClick={() => pick(o)}>
        <span>{o.label}</span>{o.value === value && <Icon name="check" />}
      </li>)}
    </ul>}
  </div>
}

const pad = n => String(n).padStart(2, '0')
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parse = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null }

/** The month grid for `year`/`month`, weeks starting on `weekStart` (0 Sunday, 1 Monday). */
export function monthGrid(year, month, weekStart = 1) {
  const first = new Date(year, month, 1)
  const lead = (first.getDay() - weekStart + 7) % 7
  const days = new Date(year, month + 1, 0).getDate()
  const cells = []
  for (let i = 0; i < lead; i++) cells.push(null)
  for (let d = 1; d <= days; d++) cells.push(new Date(year, month, d))
  while (cells.length % 7) cells.push(null)
  return cells
}

/** A themed date picker. `value` and `min` are 'YYYY-MM-DD'. */
export function DatePicker({ value, onChange, min, label, weekStart = 1, className = '' }) {
  const { open, setOpen, ref } = usePopover()
  const sel = parse(value) || new Date()
  const minD = parse(min)
  const [view, setView] = useState({ y: sel.getFullYear(), m: sel.getMonth() })
  useEffect(() => { if (open) setView({ y: sel.getFullYear(), m: sel.getMonth() }) }, [open])
  const today = iso(new Date())
  const cells = monthGrid(view.y, view.m, weekStart)
  const names = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 7 + weekStart + i).toLocaleDateString([], { weekday: 'narrow' }))
  const step = n => setView(v => { const d = new Date(v.y, v.m + n, 1); return { y: d.getFullYear(), m: d.getMonth() } })
  const prevOff = minD && new Date(view.y, view.m, 1) <= new Date(minD.getFullYear(), minD.getMonth(), 1)
  const shown = sel.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  return <div className={'pk ' + className} ref={ref}>
    <button type="button" className={'pk-btn input' + (open ? ' open' : '')} aria-haspopup="dialog" aria-expanded={open}
      aria-label={label ? `${label}: ${shown}` : undefined} onClick={() => setOpen(v => !v)}>
      <span className="pk-val">{shown}</span><Icon name="calendar" />
    </button>
    {open && <div className="pk-pop pk-cal" role="dialog" aria-label={label || 'Choose a date'}>
      <div className="pk-cal-h">
        <button type="button" className="iconbtn sm" disabled={prevOff} onClick={() => step(-1)} aria-label="Previous month"><Icon name="chevronLeft" /></button>
        <b>{new Date(view.y, view.m, 1).toLocaleDateString([], { month: 'long', year: 'numeric' })}</b>
        <button type="button" className="iconbtn sm" onClick={() => step(1)} aria-label="Next month"><Icon name="chevronRight" /></button>
      </div>
      <div className="pk-cal-g" role="grid">
        {names.map((n, i) => <span key={'h' + i} className="pk-dow" aria-hidden="true">{n}</span>)}
        {cells.map((d, i) => {
          if (!d) return <span key={i} />
          const k = iso(d)
          const off = minD && d < minD
          return <button key={i} type="button" disabled={off}
            className={'pk-day' + (k === value ? ' sel' : '') + (k === today ? ' today' : '')}
            aria-pressed={k === value} aria-label={d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}
            onClick={() => { onChange(k); setOpen(false) }}>{d.getDate()}</button>
        })}
      </div>
      <div className="pk-cal-f">
        <button type="button" className="pk-link" disabled={minD && parse(today) < minD} onClick={() => { onChange(today); setOpen(false) }}>Today</button>
        <button type="button" className="pk-link" onClick={() => { const t = new Date(); t.setDate(t.getDate() + 1); onChange(iso(t)); setOpen(false) }}>Tomorrow</button>
      </div>
    </div>}
  </div>
}

/** Times of day every `step` minutes between `from` and `to` hours, as Dropdown options. */
export function timeOptions(from = 5, to = 22, step = 15) {
  const out = []
  for (let m = from * 60; m <= to * 60; m += step) {
    const d = new Date(2024, 0, 1, Math.floor(m / 60), m % 60)
    out.push({ value: `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, label: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) })
  }
  return out
}
