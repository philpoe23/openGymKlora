import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, exerciseNameFor, exerciseNameClass } from '../lib/i18n.js'
import { DAYS, DAYN, weekOrder, weekStartOf, todayISO, fmtDate, exerciseNameText } from '../lib/format.js'
import {
  blocksOf, addDay, renameBlock, moveDay, deleteBlock, BLOCK_NAME_MAX, BLOCK_WEEKS_MAX, DEFAULT_BLOCK_WEEKS,
  blockState, blockLastDay, setBlockWeeks, startBlock, setBlockStart, draftBlock, blockDoubleUps,
  sendExercise, linkedBelow, canLinkBelow, toggleSupersetBelow,
} from '../lib/blocks.js'
import { supersetColors } from '../lib/superset-colors.js'
import { routineDays, setRoutineWeekday, copyRoutine, deleteRoutine } from '../lib/routines.js'
import { warmupFirst, warmupInsertAt, asWarmupConfig } from '../lib/warmup.js'
import { exOr } from '../lib/exercises.js'
import { exLine, cleanupSg, defaultConfig } from '../lib/history.js'
import { speedUnitOf } from '../lib/speed.js'
import { confirmSheet, menuSheet, exercisePicker, exConfigSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button, Stepper, BackButton } from '../components/ui.jsx'
import ContextMenu from '../components/ContextMenu.jsx'
import { DatePicker } from '../components/Pickers.jsx'

/* Klora: one block (lib/blocks.js) as a board: its days side by side, each a column with its
   name, its one weekday, and its exercises right there, so the whole block reads at once and the
   same lift never lands on two days unnoticed (blockDoubleUps marks it on each). Exercises are
   added, edited and dragged between days in place; a day's full editor (supersets, progression)
   is one tap away. Above the board, the block's run (lib/block-dates.js): a draft until it is
   started, then on the schedule for its weeks. */

export default function BlockEdit() {
  const nav = useNavigate()
  const { id } = useParams()
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const block = blocksOf(S.routines).blocks.find(b => b.id === id)
  useEffect(() => { if (!block) nav('/plan', { replace: true }) }, [!!block])
  useEffect(() => () => useStore.getState().autoBackupNow(), [])
  const [drag, setDrag] = useState(null)
  if (!block) return null
  const order = weekOrder(weekStartOf(S))
  const doubles = blockDoubleUps(block.days)

  const add = () => update(s => { addDay(s, id) })
  const removeBlock = () => confirmSheet({
    title: t('Delete {0}?', block.name),
    message: block.days.length === 1 ? t('Its one day goes with it.') : t('All {0} of its days go with it, and off your week.', block.days.length),
    confirmText: t('Delete block'), danger: true,
    onConfirm: () => { update(s => { deleteBlock(s, id) }); nav('/plan') },
  })
  // A card dropped on a column goes to its end, or in front of the card it was dropped on.
  const drop = (toDay, before) => {
    if (!drag) return
    update(s => {
      const from = s.routines.find(r => r.id === drag.day), to = s.routines.find(r => r.id === toDay)
      if (!from || !to || !from.ex[drag.i]) return
      const [e] = from.ex.splice(drag.i, 1)
      delete e.sg; delete e.sgName; delete e.sgRest
      const at = before == null ? to.ex.length : before - (from === to && drag.i < before ? 1 : 0)
      to.ex.splice(Math.max(0, at), 0, e)
      cleanupSg(from.ex); cleanupSg(to.ex)
      warmupFirst(from.ex); warmupFirst(to.ex)
    })
    setDrag(null)
  }

  return <div className="narrow wide bl-page">
    <BackButton label={t('My plan')} onClick={() => nav('/plan')} />
    <div className="bl-top">
      <div className="bl-top-name">
        <input className="input bl-name-in" defaultValue={block.name} maxLength={BLOCK_NAME_MAX} aria-label={t('Block name')}
          onChange={e => { const v = e.target.value; update(s => { renameBlock(s, id, v) }) }} />
        <div className="sub bl-name-sub">{block.days.length === 1 ? t('Block · 1 day') : t('Block · {0} days', block.days.length)}
          {doubles.size > 0 && <span className="bl-dup-sum"><Icon name="copy" />{doubles.size === 1 ? t('1 exercise on more than one day') : t('{0} exercises on more than one day', doubles.size)}</span>}</div>
      </div>
      <BlockRun block={block} weekStart={order[0]} />
    </div>

    <div className="bl-board" role="list" aria-label={t('Days of {0}', block.name)}>
      {block.days.map((d, i) => <DayColumn key={d.id} day={d} i={i} count={block.days.length} order={order} S={S} doubles={doubles}
        next={block.days.length > 1 ? block.days[(i + 1) % block.days.length] : null}
        drag={drag} setDrag={setDrag} drop={drop} />)}
      <button type="button" className="bl-col-add" onClick={add}><Icon name="plus" /><span>{t('Add a day')}</span></button>
    </div>
    <p className="plan-def">{t('Drag an exercise to move it to another day. Tap one to change its sets, reps and weight; right-click it for more.')}</p>

    <div style={{ height: 12 }} />
    <Button variant="danger" onClick={removeBlock}>{t('Delete block')}</Button>
  </div>
}

function DayColumn({ day: d, i, count, order, S, doubles, next, drag, setDrag, drop }) {
  const nav = useNavigate()
  const update = useStore(s => s.update)
  const toast = useUI(s => s.toast)
  const unit = S.unit || 'kg', speedUnit = speedUnitOf(S)
  const on = routineDays(S, d.id)
  const warm = warmupInsertAt(d.ex)
  const [over, setOver] = useState(false)
  const [ctx, setCtx] = useState(null)
  const groups = supersetColors(d.ex)
  const edit = fn => update(s => { const r = s.routines.find(x => x.id === d.id); if (r) { fn(r.ex, r); cleanupSg(r.ex); warmupFirst(r.ex) } })
  const addEx = () => exercisePicker((ex, quick) => {
    if (quick) { edit(x => { x.push({ id: ex.id, ...defaultConfig(ex.id) }) }); toast(t('“{0}” added to {1}', exerciseNameText(ex), d.name)) }
    else exConfigSheet(ex, null, cfg => edit(x => { x.push({ id: ex.id, ...cfg }) }), null, d, null, null, t('Add to day'))
  })
  const addWarm = () => exercisePicker((ex, quick) => {
    const put = cfg => edit(x => { x.splice(warmupInsertAt(x), 0, asWarmupConfig({ id: ex.id, ...cfg })) })
    if (quick) put(defaultConfig(ex.id)); else exConfigSheet(ex, null, put, null, d, null, null, t('Add to warm-up'))
  }, { title: t('Add a warm-up exercise') })
  const open = k => {
    const e = d.ex[k], ex = exOr(e.id)
    exConfigSheet(ex, e, cfg => edit(x => { x[k] = { id: x[k].id, sg: x[k].sg, ...(x[k].sg ? { sgName: x[k].sgName, sgRest: x[k].sgRest } : {}), ...cfg, ...(x[k].wu ? { wu: true } : {}) } }),
      () => edit(x => { x.splice(k, 1) }), d, null, null, t('Save'))
  }
  const menu = () => menuSheet({
    title: d.name,
    items: [
      { icon: 'pencil', label: t('Open the full editor'), sub: t('Supersets, progression, notes'), onClick: () => nav('/plan/r/' + d.id) },
      ...(i > 0 ? [{ icon: 'chevronLeft', label: t('Move left'), onClick: () => update(s => { moveDay(s, d.id, -1) }) }] : []),
      ...(i < count - 1 ? [{ icon: 'chevronRight', label: t('Move right'), onClick: () => update(s => { moveDay(s, d.id, 1) }) }] : []),
      { icon: 'copy', label: t('Duplicate'), onClick: () => update(s => {
        const copy = copyRoutine(d, t('Copy'))
        s.routines.splice(s.routines.findIndex(x => x.id === d.id) + 1, 0, copy)
      }) },
      ...(count > 1 ? [{ icon: 'trash', label: t('Delete {0}', d.name), danger: true, onClick: () => confirmSheet({
        title: t('Delete {0}?', d.name),
        message: d.ex.length ? t('Its exercises and its weekday go with it.') : t('It has no exercises yet.'),
        confirmText: t('Delete'), danger: true,
        onConfirm: () => update(s => { deleteRoutine(s, d.id) }),
      }) }] : []),
    ],
  })
  // Right-click (or long-press, or the menu key) on an exercise: what the board can do with it.
  const exMenu = (ev, k) => {
    ev.preventDefault()
    const r = ev.currentTarget.getBoundingClientRect()
    const fromKey = ev.clientX === 0 && ev.clientY === 0
    setCtx({ k, x: fromKey ? r.left + 12 : ev.clientX, y: fromKey ? r.bottom - 4 : ev.clientY, el: ev.currentTarget })
  }
  const closeMenu = () => setCtx(c => { if (c?.el?.isConnected) c.el.focus({ preventScroll: true }); return null })
  const menuItems = k => {
    const e = d.ex[k], name = exerciseNameText(exOr(e.id))
    const below = d.ex[k + 1], linked = linkedBelow(d.ex, k)
    const send = move => {
      update(s => { sendExercise(s, d.id, k, next.id, { move }) })
      toast(move ? t('“{0}” moved to {1}', name, next.name) : t('“{0}” added to {1}', name, next.name))
    }
    return [
      { icon: 'pencil', label: t('Edit'), onClick: () => open(k) },
      below && { icon: 'link', label: linked ? t('Unlink from the one below') : t('Superset with the one below'),
        sub: exerciseNameText(exOr(below.id)), disabled: !canLinkBelow(d.ex, k),
        onClick: () => edit(x => { toggleSupersetBelow(x, k) }) },
      next && 'sep',
      next && { icon: 'copy', label: t('Add to {0}', next.name), sub: t('Day {0}', ((i + 1) % count) + 1), onClick: () => send(false) },
      next && { icon: 'chevronRight', label: t('Move to {0}', next.name), sub: t('Day {0}', ((i + 1) % count) + 1), onClick: () => send(true) },
      'sep',
      { icon: 'trash', label: t('Remove'), danger: true, onClick: () => edit(x => { x.splice(k, 1) }) },
    ]
  }
  const dropHere = e => { e.preventDefault(); setOver(false); drop(d.id, null) }

  return <section role="listitem" className={'bl-col rk' + (over ? ' over' : '')} data-tier={i % 6}
    onDragOver={e => { if (drag) { e.preventDefault(); setOver(true) } }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false) }} onDrop={dropHere}>
    <header className="bl-col-h">
      <span className="bl-n">{i + 1}</span>
      <input className="bl-col-name" value={d.name} maxLength={60} aria-label={t('Day {0} name', i + 1)}
        onChange={e => { const v = e.target.value; update(s => { const r = s.routines.find(x => x.id === d.id); if (r) r.name = v }) }}
        onBlur={e => { if (!e.target.value.trim()) update(s => { const r = s.routines.find(x => x.id === d.id); if (r) r.name = t('Day {0}', i + 1) }) }} />
      <button className="iconbtn sm" onClick={menu} aria-label={t('More for {0}', d.name)}><Icon name="more" /></button>
    </header>
    {/* One weekday a day: a tap moves it there, a tap on the one it is on takes it off. */}
    <div className="bl-col-week" role="radiogroup" aria-label={t('Weekday for {0}', d.name)}>
      {order.map(w => <button key={w} type="button" role="radio" className={on.includes(w) ? 'on' : ''} aria-checked={on.includes(w)}
        aria-label={t(DAYN[w])} title={t(DAYN[w])} onClick={() => update(s => { setRoutineWeekday(s, d.id, w) })}>{t(DAYS[w]).slice(0, 2)}</button>)}
    </div>
    <ol className="bl-col-ex">
      {d.ex.map((e, k) => {
        const ex = exOr(e.id)
        const others = (doubles.get(e.id) || []).filter(n => n !== i)
        const ss = groups.at(k)
        return <li key={k} className={ss ? 'ssg' + (ss.pos < ss.indices.length ? ' bl-ss-join' : '') : undefined} data-ss={ss ? ss.tier : undefined}>
          {k === 0 && e.wu && <div className="bl-col-sec">{t('Warm-up')}</div>}
          {k === warm && warm > 0 && <div className="bl-col-sec">{t('Workout')}</div>}
          <button type="button" className={'bl-ex' + (e.wu ? ' wu' : '') + (others.length && !e.wu ? ' dup' : '') + (ss ? ' ss' : '') + (drag?.day === d.id && drag.i === k ? ' dragging' : '')}
            aria-haspopup="menu" onContextMenu={ev => exMenu(ev, k)}
            draggable onDragStart={ev => { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', e.id); setDrag({ day: d.id, i: k }) }}
            onDragEnd={() => setDrag(null)}
            onDrop={ev => { ev.preventDefault(); ev.stopPropagation(); setOver(false); drop(d.id, k) }}
            onClick={() => open(k)}>
            <span className={'bl-ex-t ' + exerciseNameClass(ex)}>{exerciseNameFor(ex)}</span>
            <span className="bl-ex-s">{exLine(e, unit, speedUnit)}</span>
            {ss && ss.pos === 1 && <span className="bl-ex-ss"><Icon name="link" />{e.sgName || t('Superset {0}', ss.letter)}</span>}
            {!e.wu && others.length > 0 && <span className="bl-ex-dup"><Icon name="copy" />{others.length === 1 ? t('Also on Day {0}', others[0] + 1) : t('Also on Days {0}', others.map(n => n + 1).join(', '))}</span>}
          </button>
        </li>
      })}
      {!d.ex.length && <li className="bl-col-empty">{drag ? t('Drop it here') : t('No exercises yet')}</li>}
    </ol>
    {ctx && d.ex[ctx.k] && <ContextMenu x={ctx.x} y={ctx.y} label={exerciseNameText(exOr(d.ex[ctx.k].id))} items={menuItems(ctx.k)} onClose={closeMenu} />}
    <div className="bl-col-foot">
      <Button size="sm" variant="tinted" icon="plus" onClick={addEx}>{t('Exercise')}</Button>
      <Button size="sm" variant="ghost" icon="sunrise" onClick={addWarm}>{t('Warm-up')}</Button>
    </div>
  </section>
}

const weeksText = n => (n === 1 ? t('1 week') : t('{0} weeks', n))

/** "Week 3 of 8", "Draft", "Starts 12 Jan", "Finished": where a block stands, in a word or three. */
export function blockStateText(st) {
  if (st.state === 'draft') return t('Draft')
  if (st.state === 'upcoming') return t('Starts {0}', fmtDate(st.start, true))
  if (st.state === 'finished') return t('Finished')
  if (st.week && st.weeks) return t('Week {0} of {1}', st.week, st.weeks)
  return st.week ? t('Week {0}', st.week) : t('On')
}

// The block's run: its length, and either the way out of draft or the dates it is on.
function BlockRun({ block, weekStart }) {
  const update = useStore(s => s.update)
  const today = todayISO()
  const st = blockState(block.days[0], today)
  const weeks = st.weeks || DEFAULT_BLOCK_WEEKS
  const start = () => useUI.getState().openSheet(close => <StartSheet block={block} weeks={weeks} close={close} />)
  const toDraft = () => confirmSheet({
    title: t('Make {0} a draft again?', block.name),
    message: t('Its days come off your schedule until you start it again. Their weekdays are kept.'),
    confirmText: t('Make it a draft'),
    onConfirm: () => update(s => { draftBlock(s, block.id) }),
  })
  // A block from before blocks had dates is on with no start: dated from this week's first day.
  const thisWeek = () => { const d = new Date(today + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay() - weekStart + 7) % 7)); return d }
  const dates = st.start ? [fmtDate(st.start, true), st.last ? fmtDate(st.last, true) : null].filter(Boolean).join(' – ') : ''
  const pct = st.state === 'live' && st.week && st.weeks ? Math.min(1, st.week / st.weeks) : st.state === 'finished' ? 1 : 0

  return <section className={'bl-run ' + st.state} aria-label={t('When this block runs')}>
    <div className="bl-run-top">
      <span className="bl-run-state">{st.state === 'draft' && <Icon name="pencil" />}{blockStateText(st)}</span>
      {dates && <span className="bl-run-dates">{dates}</span>}
    </div>
    {pct > 0 && <span className="bl-run-bar" role="progressbar" aria-valuemin={0} aria-valuemax={st.weeks || 1} aria-valuenow={st.week || st.weeks}
      aria-label={blockStateText(st)}><i style={{ transform: `translateX(${pct * 100 - 100}%)` }} /></span>}
    {st.state === 'draft' && <p className="bl-run-p">{t('None of its days are on your schedule while it’s a draft. Build it, then start it.')}</p>}
    <div className="bl-run-row">
      <span className="bl-run-l">{t('Length')}</span>
      <Stepper value={weeks} min={1} max={BLOCK_WEEKS_MAX} decimal={false} ariaLabel={t('Weeks')}
        onChange={v => update(s => { setBlockWeeks(s, block.id, v) })} />
      <span className="bl-run-u">{weeks === 1 ? t('week') : t('weeks')}</span>
    </div>
    {st.state !== 'draft' && <div className="bl-run-row">
      <span className="bl-run-l">{st.state === 'upcoming' ? t('Starts') : t('Started')}</span>
      {st.start
        ? <DatePicker value={st.start} weekStart={weekStart} label={t('Start date')} onChange={d => update(s => { setBlockStart(s, block.id, d) })} />
        : <Button size="sm" icon="calendar" onClick={() => update(s => { setBlockStart(s, block.id, isoDay(thisWeek())) })}>{t('Start it this week')}</Button>}
    </div>}
    <div className="bl-run-a">
      {st.state === 'draft'
        ? <Button variant="primary" icon="play" onClick={start}>{t('Start block')}</Button>
        : <Button size="sm" variant="ghost" icon="pencil" onClick={toDraft}>{t('Make it a draft')}</Button>}
    </div>
  </section>
}

const isoDay = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')

function StartSheet({ block, weeks, close }) {
  const update = useStore(s => s.update)
  const S = useStore(s => s.S)
  const [start, setStart] = useState(todayISO())
  const last = blockLastDay({ start, weeks })
  const unplaced = block.days.filter(d => !routineDays(S, d.id).length).length
  const go = () => {
    update(s => { startBlock(s, block.id, start) })
    useUI.getState().toast(start > todayISO() ? t('{0} starts {1}', block.name, fmtDate(start, true)) : t('{0} is on your schedule', block.name))
    close()
  }
  return <>
    <h3>{t('Start {0}', block.name)}</h3>
    <div className="muted small" style={{ marginBottom: 14, lineHeight: 1.45 }}>
      {t('It runs {0}, to {1}. From the day it starts, its days are on your schedule on their weekdays.', weeksText(weeks), fmtDate(last, true))}
    </div>
    <div className="bl-run-row">
      <span className="bl-run-l">{t('Starts')}</span>
      <DatePicker value={start} min={todayISO()} weekStart={weekStartOf(S)} label={t('Start date')} onChange={setStart} />
    </div>
    {unplaced > 0 && <div className="bl-run-warn"><Icon name="info" />
      {unplaced === block.days.length ? t('None of its days has a weekday yet: pick them on the block first.')
        : unplaced === 1 ? t('One of its days has no weekday yet.') : t('{0} of its days have no weekday yet.', unplaced)}</div>}
    <div style={{ height: 14 }} />
    <Button variant="primary" icon="play" onClick={go}>{t('Start block')}</Button>
  </>
}
