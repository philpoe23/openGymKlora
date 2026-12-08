import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, tn } from '../lib/i18n.js'
import { fmtDate, exCount, weekStartOf, weekOrder, DAYS, DAYN } from '../lib/format.js'
import { weekFromChosenDays, weekRows } from '../lib/schedule.js'
import ProgramPreview from '../components/ProgramPreview.jsx'
import { parsePlan, mergePlan } from '../lib/plan-share.js'
import { clientApi } from '../lib/trainer.js'
import { useCheckins } from '../lib/use-realtime.js'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'
import { Avatar, Thread } from './Trainer.jsx'

// Klora Fitness: the client's side. What their trainer sent them, and the check-in thread.
// A routine she sends is a plan file; adding it goes through the same merge as importing one
// (lib/plan-share.js), so it lands as new routines and never touches the ones already there.

export default function Coaching() {
  const nav = useNavigate()
  const toast = useUI(s => s.toast)
  const update = useStore(s => s.update)
  const unit = useStore(s => s.S.unit) || 'kg'
  const ws = useStore(s => weekStartOf(s.S))
  const [d, setD] = useState(null)
  const [error, setError] = useState(null)
  const load = (read = false) => clientApi.training(read).then(v => { setD(v); setError(null) }).catch(e => setError(e.message))
  useEffect(() => { load(true) }, [])
  useCheckins(() => load(true))

  // The trainer's schedule, when she sent one (lib/schedule.js): pinned days replace the week as
  // they come; a number of days a week asks which weekdays first, then puts the program days on
  // them in order. Without one the week is left alone.
  const add = async (a, days) => {
    let bundle
    try { bundle = parsePlan(a.bundle, unit) }
    catch (e) { toast(t('Couldn’t read that plan: {0}', e.message)); return }
    const mode = a.schedule?.mode
    if (mode === 'perWeek' && !days) { openPickDays(a, bundle, ws, chosen => add(a, chosen)); return }
    if (mode === 'perWeek') bundle = { ...bundle, week: weekFromChosenDays(bundle.routines.map(r => r.id), days, ws) }
    const withWeek = (mode === 'days' || mode === 'perWeek') && Object.keys(bundle.week || {}).length > 0
    update(s => mergePlan(s, bundle, { schedule: withWeek }))
    try { await clientApi.accept(a.id) } catch { /* added locally either way; marked next time */ }
    toast(withWeek ? t('Added to your plan, and your week is set') : tn('Added {0} routine to your plan', 'Added {0} routines to your plan', bundle.routineCount))
    load()
  }

  if (error) return <div className="narrow">
    <div className="hdr"><div><h1>{t('Coach')}</h1></div></div>
    <div className="card small" style={{ color: 'var(--red)' }}>{t('Couldn’t reach your coach’s server: {0}', error)}
      <div style={{ marginTop: 10 }}><Button size="sm" onClick={() => load(true)}>{t('Try again')}</Button></div></div>
  </div>
  if (!d) return <div className="narrow"><div className="hdr"><div><h1>{t('Coach')}</h1><div className="sub">{t('Loading…')}</div></div></div></div>

  const fresh = d.assignments.filter(a => !a.accepted)
  const added = d.assignments.filter(a => a.accepted)
  const coach = d.trainer?.name

  return <div className="narrow">
    <div className="hdr"><div><h1>{t('Coach')}</h1>
      <div className="sub">{fresh.length ? (fresh.length === 1 ? t('A new routine from your coach') : t('{0} new routines from your coach', fresh.length)) : t('Programs and check-ins')}</div></div></div>

    <div className="pt-card">
      {coach ? <Avatar id={coach} name={coach} lg /> : <span className="kl-av lg"><Icon name="person" /></span>}
      <div style={{ minWidth: 0 }}>
        <h2>{coach || t('No coach yet')}</h2>
        <p>{coach ? t('Your personal trainer. Check in after a session, ask anything.') : t('When your trainer sends you a routine, it shows up here.')}</p>
      </div>
    </div>

    {fresh.map(a => <div key={a.id} className="pt-new">
      <div className="row between" style={{ alignItems: 'flex-start', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div className="kl-assign-t">{a.name}</div>
          <div className="kl-assign-s">{exCount(a.exercises)} · {fmtDate(new Date(a.at).toISOString().slice(0, 10), true)}</div>
        </div>
        <span className="kl-badge hot"><Icon name="sparkles" />{t('New')}</span>
      </div>
      {a.note && <div className="pt-note">{a.note}</div>}
      <AssignmentSchedule a={a} ws={ws} />
      <Preview a={a} unit={unit} />
      <div style={{ height: 12 }} />
      <Button variant="primary" icon="plus" onClick={() => add(a)}>{a.schedule?.mode === 'perWeek' ? t('Choose my days') : t('Add to my plan')}</Button>
    </div>)}

    {coach && <>
      <h4 className="sec">{t('Check-ins')}</h4>
      <div className="card">
        <Thread messages={d.messages} mine="client" placeholder={t('Message {0}', coach)}
          quick={[t('Finished today’s session'), t('Feeling sore today'), t('Can we adjust my plan?')]}
          onSend={text => clientApi.message(text).then(() => load(true)).catch(e => toast(e.message))} />
      </div>
    </>}

    {!!added.length && <>
      <h4 className="sec">{t('In your plan')}</h4>
      {added.map(a => <div key={a.id} className="kl-assign">
        <div className="kl-assign-m">
          <div className="kl-assign-t">{a.name}</div>
          <div className="kl-assign-s">{t('Added {0}', fmtDate(new Date(a.accepted).toISOString().slice(0, 10), true))}</div>
        </div>
        <Button size="sm" variant="tinted" trailingIcon="chevronRight" onClick={() => nav('/plan')}>{t('Plan')}</Button>
      </div>)}
    </>}
  </div>
}

/* ------------------------------------------------------------- schedule -- */

// What the trainer set for the week, in a line above the button.
function AssignmentSchedule({ a, ws }) {
  const sc = a.schedule
  const names = useMemo(() => Object.fromEntries((a.bundle?.routines || []).map(r => [r.id, r.name])), [a])
  if (!sc) return null
  if (sc.mode === 'perWeek') return <div className="pt-sched"><Icon name="calendar" />
    <span>{tn('{0} day a week', '{0} days a week', sc.days)} · {t('You choose which days.')}</span></div>
  const rows = weekRows(sc.week, ws)
  if (!rows.length) return null
  return <div className="pt-sched"><Icon name="calendar" /><span>
    {rows.map(r => t(DAYS[r.day]) + ': ' + r.ids.map(id => names[id] || '').filter(Boolean).join(' + ')).join(' · ')}
    <span className="dim"> · {t('Adding it replaces your current week.')}</span></span></div>
}

// The days of a program, tucked away until asked for.
function Preview({ a, unit }) {
  const [open, setOpen] = useState(false)
  const bundle = useMemo(() => { try { return open ? parsePlan(a.bundle, unit) : null } catch { return null } }, [a, unit, open])
  return <div className="pt-preview">
    <button type="button" className="pt-preview-t" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <Icon name={open ? 'chevronUp' : 'chevronDown'} />{open ? t('Hide exercises') : t('See exercises')}</button>
    {open && bundle && <ProgramPreview bundle={bundle} unit={unit} />}
  </div>
}

// "Days per week": the client picks that many weekdays; the program days go onto them in order.
function PickDays({ close, a, bundle, ws, onPick }) {
  const need = a.schedule.days
  const [days, setDays] = useState([])
  const order = weekOrder(ws)
  const flip = d => setDays(v => v.includes(d) ? v.filter(x => x !== d) : v.length >= need ? v : [...v, d])
  const week = weekFromChosenDays(bundle.routines.map(r => r.id), days, ws)
  const names = Object.fromEntries(bundle.routines.map(r => [r.id, r.name]))
  return <>
    <h3>{t('Choose your training days')}</h3>
    <div className="muted small" style={{ marginBottom: 14, lineHeight: 1.45 }}>
      {t('Your coach planned {0}. Pick the days that suit you.', tn('{0} day a week', '{0} days a week', need))}</div>
    <div className="sc-week rk" role="group" aria-label={t('Training days')}>
      {order.map(d => <button key={d} type="button" className={days.includes(d) ? 'on' : ''} aria-pressed={days.includes(d)} aria-label={t(DAYN[d])}
        disabled={!days.includes(d) && days.length >= need} onClick={() => flip(d)}>{t(DAYS[d])}</button>)}
    </div>
    <div className="sc-sum" style={{ marginTop: 10 }}>{days.length < need
      ? t('{0} of {1} picked', days.length, need)
      : weekRows(week, ws).map(r => t(DAYS[r.day]) + ': ' + r.ids.map(id => names[id]).join(' + ')).join(' · ')}</div>
    <div style={{ height: 14 }} />
    <Button variant="primary" icon="plus" disabled={days.length !== need} onClick={() => { close(); onPick(days) }}>{t('Add to my plan')}</Button>
  </>
}
const openPickDays = (a, bundle, ws, onPick) =>
  useUI.getState().openSheet(close => <PickDays close={close} a={a} bundle={bundle} ws={ws} onPick={onPick} />)
