import { Fragment, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { exOr } from '../lib/exercises.js'
import { exerciseNameFor, exerciseNameClass } from '../lib/i18n.js'
import { exerciseNameText, fmtDate, weekOrder, weekStartOf, todayISO, DAYS, DAYN, MONDAY } from '../lib/format.js'
import { cleanSchedule, weekRows } from '../lib/schedule.js'
import { exLine, defaultConfig, cleanupSg, moveRoutineEntry } from '../lib/history.js'
import { warmupFirst, warmupInsertAt, asWarmupConfig } from '../lib/warmup.js'
import { speedUnitOf } from '../lib/speed.js'
import { POLICIES_FOR, POLICY_NAME, POLICY_DESC } from '../lib/progression.js'
import { programApi, trainerApi, newProgram, newDay, programBundle, programDraft, copyDay, programExercises, tierMap, bundleStarting } from '../lib/trainer.js'
import { blockLastDay, BLOCK_WEEKS_MAX } from '../lib/blocks.js'
import { DatePicker } from '../components/Pickers.jsx'
import { exercisePicker, exConfigSheet, confirmSheet } from '../sheets.jsx'
import { Thumb } from '../components/Media.jsx'
import { openVideoLinkSheet } from '../components/TrainerVideo.jsx'
import { useVideos, ensureVideos } from '../store/useVideos.js'
import { supersetColors } from '../lib/superset-colors.js'
import Icon from '../components/Icon.jsx'
import { Button, SelectRow, Segmented, Stepper, BackButton } from '../components/ui.jsx'
import { Avatar, TrainerSwitch } from './Trainer.jsx'

// Klora Fitness: the trainer's program library. She builds a program once (days of exercises,
// with sets, reps, weights and progression, through the same exercise sheets her own routines
// use) and sends it to any number of clients. Like the rest of her side it is English-only.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/* --------------------------------------------------------------- library -- */

export default function Programs() {
  const nav = useNavigate()
  const [list, setList] = useState(null)
  const [error, setError] = useState(null)
  const [names, setNames] = useState({})
  const load = () => programApi.list().then(d => { setList(d.programs); setError(null) }).catch(e => setError(e.message))
  useEffect(() => { load() }, [])
  // Whose draft a program is (one started from a client's page and not set for them yet).
  useEffect(() => {
    if (!list?.some(p => p.forClient)) return
    trainerApi.clients().then(d => setNames(Object.fromEntries(d.clients.map(c => [c.id, c.name])))).catch(() => {})
  }, [list])

  return <div className="narrow wide pg-library">
    <div className="hdr">
      <div><h1>Programs</h1>
        <div className="sub">{list ? (list.length ? plural(list.length, 'program', 'programs') + ' in your library' : 'Build once, set it for any client') : 'Loading your library…'}</div></div>
      <div className="hdr-actions">
        <button className="iconbtn" onClick={() => nav('/trainer/program/new')} aria-label="New program"><Icon name="plus" /></button>
      </div>
    </div>
    <TrainerSwitch value="programs" />

    {error && <div className="card small" style={{ color: 'var(--red)' }}>Couldn’t load your programs: {error}
      <div style={{ marginTop: 10 }}><Button size="sm" onClick={load}>Try again</Button></div></div>}

    {list && !list.length && <div className="tr-empty">
      <div className="kl-weights" aria-hidden="true"><span className="rk rk-lilac" /><span className="rk rk-butter" /><span className="rk rk-mint" /><span className="rk rk-rose" /></div>
      <h3>No programs yet</h3>
      <p>Lay out the days, pick the exercises and set the sets, reps and weights. Then send it to as many clients as you like.</p>
      <Button variant="primary" icon="plus" onClick={() => nav('/trainer/program/new')}>Build a program</Button>
    </div>}

    {!!list?.length && <>
      <div className="pg-list">
        {list.map(p => <button key={p.id} className="pg-card" onClick={() => nav('/trainer/program/' + encodeURIComponent(p.id))}>
          <span className="pg-card-t">{p.name}{isDraftFor(p) && <span className="pg-draft">Draft{names[p.forClient] ? ' for ' + names[p.forClient].split(' ')[0] : ''}</span>}</span>
          <span className="pg-card-s">{plural(p.days, 'day', 'days')}{p.weeks ? ' · ' + plural(p.weeks, 'week', 'weeks') : ''} · {plural(p.exercises, 'exercise', 'exercises')}
            {p.assigned ? ' · sent to ' + plural(p.assigned, 'client', 'clients') : ''}</span>
          {p.note && <span className="pg-card-n">{p.note}</span>}
          <span className="pg-days">{p.dayNames.slice(0, 6).map((d, i) => <span key={i} className="rk" data-tier={i % 6}>{d}</span>)}</span>
        </button>)}
      </div>
      <div style={{ height: 14 }} />
      <Button icon="plus" onClick={() => nav('/trainer/program/new')}>New program</Button>
    </>}
  </div>
}

/** A program started for one client from their page, not yet set for anyone: their draft. */
export const isDraftFor = (p, clientId) => !!p.forClient && !p.assigned && (clientId == null || p.forClient === clientId)

/* ------------------------------------------------------------- schedule -- */

// When the program is trained, chosen as she sends it (lib/schedule.js): she pins each program
// day to weekdays, sets a number of days a week for the client to place, or leaves the week to
// them. `value` { mode: 'none' | 'days' | 'perWeek', pins, perWeek }.
export const noSchedule = routines => ({ mode: 'none', pins: {}, perWeek: Math.min(7, Math.max(1, routines?.length || 3)) })

export function SchedulePicker({ routines, value, onChange }) {
  const ws = useStore(s => weekStartOf(s.S))
  const order = weekOrder(ws)
  const set = patch => onChange({ ...value, ...patch })
  const flip = (rid, d) => {
    const had = value.pins[rid] || []
    set({ pins: { ...value.pins, [rid]: had.includes(d) ? had.filter(x => x !== d) : [...had, d] } })
  }
  const pinned = routines.filter(r => value.pins[r.id]?.length).length
  return <div className="sc">
    <h4 className="sec" style={{ marginTop: 16 }}>Training days</h4>
    <Segmented value={value.mode} onChange={mode => set({ mode })} options={[
      { value: 'days', label: 'Set the days' }, { value: 'perWeek', label: 'Days per week' }, { value: 'none', label: 'Client decides' }
    ]} />
    {value.mode === 'days' && <>
      <div className="sc-sum">Pick the weekday(s) for each day of the program. Adding it replaces the client’s current week.</div>
      <div className="sc-days">
        {routines.map((r, i) => <div key={r.id} className="sc-day rk" data-tier={i % 6}>
          <div className="sc-day-t"><span className="sc-dot" aria-hidden="true" /><span>{r.name || 'Day ' + (i + 1)}</span></div>
          <div className="sc-week" role="group" aria-label={`Weekdays for ${r.name || 'day ' + (i + 1)}`}>
            {order.map(d => {
              const on = (value.pins[r.id] || []).includes(d)
              return <button key={d} type="button" className={on ? 'on' : ''} aria-pressed={on} aria-label={DAYN[d]} onClick={() => flip(r.id, d)}>{DAYS[d]}</button>
            })}
          </div>
        </div>)}
      </div>
      {pinned < routines.length && <div className="sc-sum">{pinned ? `${routines.length - pinned} of ${plural(routines.length, 'day', 'days')} not on the week yet.` : 'No days picked yet.'}</div>}
    </>}
    {value.mode === 'perWeek' && <>
      <div className="sc-per">
        <span><b>{plural(value.perWeek, 'day', 'days')}</b> a week</span>
        <Stepper value={value.perWeek} min={1} max={7} decimal={false} ariaLabel="days per week" onChange={v => set({ perWeek: Math.min(7, Math.max(1, Math.round(+v || 1))) })} />
      </div>
      <div className="sc-sum">The client picks which weekdays when they add it; the program days go onto them in order.</div>
    </>}
    {value.mode === 'none' && <div className="sc-sum">Their week stays as it is; they put the days where they like.</div>}
  </div>
}

/** The schedule to send, or null; `false` when "Set the days" has none picked yet. */
export function scheduleToSend(value, routines) {
  if (value.mode === 'none') return null
  const sched = cleanSchedule(value.mode, { pins: value.pins, perWeek: value.perWeek, routineIds: routines.map(r => r.id) })
  return sched || false
}

/** "Mon: Push · Thu: Pull", "3 days a week", or '' — an assignment's schedule in a line. */
export function scheduleLine(schedule, names = {}, ws = MONDAY) {
  if (!schedule) return ''
  if (schedule.mode === 'perWeek') return plural(schedule.days, 'day', 'days') + ' a week'
  if (schedule.mode === 'days') return weekRows(schedule.week, ws).map(r => DAYS[r.day] + (r.ids.some(id => names[id]) ? ': ' + r.ids.map(id => names[id] || '').filter(Boolean).join(' + ') : '')).join(' · ')
  return ''
}

/* ----------------------------------------------------------- send sheet -- */

// `only` { id, name }: sending from one client's page goes to that client, no picking. From the
// library she picks any number of clients.
function SendSheet({ close, draft, bundle, only, onSent }) {
  const toast = useUI(s => s.toast)
  const [clients, setClients] = useState(null)
  const [tiers, setTiers] = useState({})
  const [picked, setPicked] = useState(only ? [only.id] : [])
  const [note, setNote] = useState(draft.note || '')
  const [busy, setBusy] = useState(false)
  const routines = bundle.routines || []
  const [sched, setSched] = useState(() => noSchedule(routines))
  // The day the block starts in their plan (lib/block-dates.js): today, or a day ahead so it is
  // waiting for them, off their schedule until then.
  const [start, setStart] = useState(todayISO())
  const weeks = routines[0]?.blockWeeks || null
  useEffect(() => {
    if (only) return
    trainerApi.clients().then(d => {
      setClients(d.clients.filter(c => !c.disabled).sort((a, b) => String(a.name).localeCompare(String(b.name))))
      setTiers(tierMap(d.clients))
    }).catch(e => toast(e.message))
  }, [])
  const toggle = id => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])
  const schedule = scheduleToSend(sched, routines)
  const send = async () => {
    if (schedule === false) { toast('Pick a weekday for at least one day, or choose another option'); return }
    setBusy(true)
    const name = draft.name.trim() || 'Program'
    const sent = bundleStarting(bundle, start)
    const results = await Promise.allSettled(picked.map(id => trainerApi.assign(id, { name, note, bundle: sent, programId: draft.id, schedule })))
    setBusy(false)
    const failed = results.filter(r => r.status === 'rejected')
    if (failed.length) { toast(`Couldn’t set it for ${plural(failed.length, 'client', 'clients')}: ${failed[0].reason?.message || ''}`); return }
    toast(only ? `Program set for ${only.name || 'them'}. It’s in their app now` : picked.length === 1 ? 'Program set. It’s in their app now' : `Program set for ${picked.length} clients`)
    close()
    onSent?.(picked)
  }
  return <>
    <h3>Set “{draft.name.trim() || 'Program'}”{only ? ` for ${only.name || 'this client'}` : ''}</h3>
    <div className="muted small" style={{ marginBottom: 14, lineHeight: 1.45 }}>
      {only ? 'It goes straight into their plan in the app: nothing for them to accept.'
        : 'It goes straight into each client’s plan in the app: nothing for them to accept.'} Editing the program later doesn’t change programs already set.
    </div>
    {!only && (!clients ? <div className="muted small">Loading clients…</div>
      : !clients.length ? <div className="muted small">No clients yet. Invite one from the Clients tab first.</div>
      : clients.map(c => <button key={c.id} className={'kl-pick' + (picked.includes(c.id) ? ' on' : '')} onClick={() => toggle(c.id)} aria-pressed={picked.includes(c.id)}>
        <span className="kl-check"><Icon name="check" /></span>
        <Avatar id={c.id} name={c.name} tier={tiers[c.id]} />
        <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>{c.name}</span>
      </button>))}
    <h4 className="sec" style={{ marginTop: 16 }}>Starts</h4>
    <div className="pg-start">
      <DatePicker value={start} min={todayISO()} label="Start date" onChange={setStart} />
      <span className="sc-sum" style={{ margin: 0 }}>{weeks ? `Runs ${plural(weeks, 'week', 'weeks')}, to ${fmtDate(blockLastDay({ start, weeks }), true)}.` : 'No end date.'}
        {start > todayISO() ? ' It waits in their plan until then.' : ''}</span>
    </div>
    {!!routines.length && <SchedulePicker routines={routines} value={sched} onChange={setSched} />}
    <div style={{ height: 14 }} />
    <textarea className="input" rows={2} maxLength={500} placeholder="A note for them: how heavy to start, what to focus on" value={note} onChange={e => setNote(e.target.value)} />
    <div style={{ height: 12 }} />
    <Button variant="primary" icon="check" disabled={!picked.length || busy || schedule === false} onClick={send}>
      {busy ? 'Setting…' : only ? `Set for ${only.name || 'client'}` : picked.length > 1 ? `Set for ${picked.length} clients` : 'Set program'}</Button>
  </>
}
/** Opens the send sheet. `only` { id, name } sends to that one client without the picker. */
export const openSendProgram = (draft, bundle, only, onSent) =>
  useUI.getState().openSheet(close => <SendSheet close={close} draft={draft} bundle={bundle} only={only} onSent={onSent} />)

/* --------------------------------------------------------------- editor -- */

function Day({ day, n, count, unit, speedUnit, edit, onMove, onCopy, onRemove }) {
  const toast = useUI(s => s.toast)
  const videos = useVideos(s => s.map)
  // Every change ends with the warm-up exercises back on top (lib/warmup.js).
  const editEx = fn => edit(d => { fn(d.ex); warmupFirst(d.ex) })
  const add = () => exercisePicker((ex, quick) => {
    if (quick) {
      editEx(x => { x.push({ id: ex.id, ...defaultConfig(ex.id) }) })
      toast(`“${exerciseNameText(ex)}” added to ${day.name || 'the day'}`)
    } else exConfigSheet(ex, null, cfg => editEx(x => { x.push({ id: ex.id, ...cfg }) }), null, day, null, null, 'Add to day')
  })
  const addWarmup = () => exercisePicker((ex, quick) => {
    const put = cfg => editEx(x => { x.splice(warmupInsertAt(x), 0, asWarmupConfig({ id: ex.id, ...cfg })) })
    if (quick) { put(defaultConfig(ex.id)); toast(`“${exerciseNameText(ex)}” added to the warm-up`) }
    else exConfigSheet(ex, null, put, null, day, null, null, 'Add to warm-up')
  }, { title: 'Add a warm-up exercise' })
  const warmCount = warmupInsertAt(day.ex)
  const remove = i => editEx(x => { x.splice(i, 1); cleanupSg(x) })
  const move = (i, dir) => editEx(x => {
    const next = moveRoutineEntry(x, i, dir)
    if (next) { x.splice(0, x.length, ...next); cleanupSg(x) }
  })
  const link = i => editEx(x => {
    const cur = x[i], prev = x[i - 1]
    if (cur.sg && prev.sg && cur.sg === prev.sg) delete cur.sg
    else { const g = prev.sg || ('sg' + Date.now().toString(36) + i); prev.sg = g; cur.sg = g }
    cleanupSg(x)
  })

  const ss = supersetColors(day.ex)
  return <section className="pg-day rk" data-tier={(n - 1) % 6}>
    <div className="pg-day-h">
      <span className="pg-day-n">{n}</span>
      <input className="input pg-day-name" value={day.name} maxLength={60} placeholder={'Day ' + n} aria-label={`Day ${n} name`}
        onChange={e => { const v = e.target.value; edit(d => { d.name = v }) }} />
      <button className="iconbtn" disabled={n === 1} onClick={() => onMove(-1)} aria-label="Move day up"><Icon name="chevronUp" /></button>
      <button className="iconbtn" disabled={n === count} onClick={() => onMove(1)} aria-label="Move day down"><Icon name="chevronDown" /></button>
      <button className="iconbtn" onClick={onCopy} aria-label="Duplicate day"><Icon name="copy" /></button>
      <button className="iconbtn" disabled={count === 1} onClick={onRemove} aria-label="Delete day"><Icon name="trash" /></button>
    </div>
    <div className="pg-day-body">
      <SelectRow icon="chartLine" title="Progression" sheetTitle="Progression"
        value={day.prog || 'linear'} onChange={v => edit(d => { d.prog = v })}
        options={POLICIES_FOR.reps.map(p => ({ value: p, label: POLICY_NAME[p], subtitle: POLICY_DESC[p] }))} />
      {day.ex.length ? <div className="pg-ex-list">{day.ex.map((e, i) => {
        const ex = exOr(e.id)
        const linked = i > 0 && e.sg && day.ex[i - 1].sg === e.sg
        const g = ss.at(i)
        return <Fragment key={i}>
        {i === 0 && e.wu && <div className="re-block wu">Warm-up<span>Warm-up sets only. They don’t count toward progression or records.</span></div>}
        {i === warmCount && warmCount > 0 && <div className="re-block">Workout</div>}
        {g?.pos === 1 && <div className="pg-ss-h ssg" data-ss={g.tier}><span className="ss-tag"><Icon name="link" />Superset {g.letter}{e.sgName ? ' · ' + e.sgName : ''}</span></div>}
        <div className={'pg-ex' + (g ? ' in-ss ssg' : '') + (linked ? ' linked' : '') + (e.wu ? ' is-wu' : '')} data-ss={g?.tier}>
          <button type="button" className="pg-ex-open" onClick={() =>
            exConfigSheet(ex, e, cfg => editEx(x => { x[i] = { id: x[i].id, sg: x[i].sg, ...(x[i].sg ? { sgName: x[i].sgName, sgRest: x[i].sgRest } : {}), ...cfg, ...(x[i].wu ? { wu: true } : {}) }; cleanupSg(x) }), () => remove(i), day, null, null, 'Save')}>
            <Thumb ex={ex} />
            <span className="pg-ex-m"><span className={'pg-ex-t ' + exerciseNameClass(ex)}>{g && <span className="ss-pos" style={{ marginInlineEnd: 6 }}>{g.letter}{g.pos}</span>}{exerciseNameFor(ex)}</span>
              <span className="pg-ex-s">{exLine(e, unit, speedUnit)}</span>
              {e.note && <span className="pg-ex-s dim">{e.note}</span>}</span>
          </button>
          <div className="pg-ex-ctl">
            <button className={'iconbtn sm' + (videos[e.id] ? ' on-ss' : '')} onClick={() => openVideoLinkSheet(ex)} aria-label={videos[e.id] ? 'Change your video link' : 'Add your video link'} title={videos[e.id] ? 'Your video is set' : 'Add your video link'}><Icon name="play" /></button>
            {i > 0 && <button className={'iconbtn sm' + (linked ? ' on-ss' : '')} onClick={() => link(i)} aria-label={linked ? 'Unlink from the exercise above' : 'Superset with the exercise above'} aria-pressed={!!linked}><Icon name="link" /></button>}
            <button className="iconbtn sm" disabled={!moveRoutineEntry(day.ex, i, -1)} onClick={() => move(i, -1)} aria-label="Move up"><Icon name="chevronUp" /></button>
            <button className="iconbtn sm" disabled={!moveRoutineEntry(day.ex, i, 1)} onClick={() => move(i, 1)} aria-label="Move down"><Icon name="chevronDown" /></button>
          </div>
        </div>
        </Fragment>
      })}</div> : <div className="pg-ex-empty">No exercises on this day yet.</div>}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <Button size="sm" variant="tinted" icon="sunrise" onClick={addWarmup}>Add warm-up</Button>
        <Button size="sm" variant="tinted" icon="plus" onClick={add}>Add exercise</Button>
      </div>
    </div>
  </section>
}

export function ProgramEdit() {
  const { pid } = useParams()
  const nav = useNavigate()
  const { search } = useLocation()
  // Opened from a client's page (?for=<client id>): sending goes straight to that client, and
  // back leads to them. Their name comes from the roster.
  const forId = new URLSearchParams(search).get('for') || null
  const [forClient, setForClient] = useState(forId ? { id: forId, name: '' } : null)
  useEffect(() => {
    if (!forId) { setForClient(null); return }
    trainerApi.clients().then(d => setForClient({ id: forId, name: d.clients.find(c => c.id === forId)?.name || '' })).catch(() => {})
  }, [forId])
  useEffect(() => { ensureVideos() }, [])
  const backTo = forId ? '/trainer/' + encodeURIComponent(forId) : '/trainer/programs'
  const toast = useUI(s => s.toast)
  const S = useStore(s => s.S)
  const unit = S.unit || 'kg'
  const [draft, setDraft] = useState(null)
  const [meta, setMeta] = useState(null)
  const [status, setStatus] = useState('saved')
  const [error, setError] = useState(null)
  const dirty = useRef(false)
  const latest = useRef(null)
  const saved = useRef(null)
  const here = useRef(true)
  latest.current = draft

  useEffect(() => {
    // A new program gets its address once it is first saved; that is still the draft on screen.
    if (latest.current && latest.current.id === pid) return
    dirty.current = false
    if (pid === 'new') { setDraft(newProgram(forId)); setMeta(null); return }
    programApi.get(pid).then(d => { setDraft(programDraft(d.program, unit)); setMeta(d.program) }).catch(e => setError(e.message))
  }, [pid])

  const save = d => {
    if (!d || d === saved.current || (!programExercises(d) && !d.name.trim())) return Promise.resolve()
    saved.current = d
    if (here.current) setStatus('saving')
    return programApi.save({ id: d.id, name: d.name, note: d.note, forClient: d.forClient || '', bundle: programBundle(useStore.getState().S, d) })
      .then(r => {
        if (!here.current) return
        setStatus(latest.current === d ? 'saved' : 'dirty')
        setMeta(r.program)
        if (pid === 'new') nav('/trainer/program/' + encodeURIComponent(r.program.id) + search, { replace: true })
      })
      .catch(e => { saved.current = null; if (here.current) setStatus('error'); toast('Couldn’t save: ' + e.message) })
  }
  // Every change saves itself shortly after the last keystroke, the way a routine does.
  useEffect(() => {
    if (!dirty.current || !draft) return
    setStatus('dirty')
    const h = setTimeout(() => save(draft), 700)
    return () => clearTimeout(h)
  }, [draft])
  // Leaving with a change still pending saves it on the way out.
  useEffect(() => () => { here.current = false; if (dirty.current) save(latest.current) }, [])

  const change = fn => { dirty.current = true; setDraft(d => { const n = structuredClone(d); fn(n); return n }) }
  const editDay = id => fn => change(d => fn(d.days.find(x => x.id === id)))

  if (error) return <div className="narrow">
    <BackButton label={forId ? 'Client' : 'Programs'} onClick={() => nav(backTo)} />
    <div className="card small" style={{ color: 'var(--red)' }}>Couldn’t open this program: {error}</div>
  </div>
  if (!draft) return <div className="narrow"><div className="hdr"><div><h1>Program</h1><div className="sub">Loading…</div></div></div></div>

  const total = programExercises(draft)
  const speedUnit = speedUnitOf(S)
  const send = toClient => {
    if (!draft.name.trim()) { toast('Give the program a name first'); return }
    // Once set for the client it was a draft for, it is no longer their draft.
    const sent = ids => {
      if (draft.forClient && ids.includes(draft.forClient)) {
        dirty.current = false
        programApi.save({ id: draft.id, name: draft.name, note: draft.note, forClient: '', bundle: programBundle(useStore.getState().S, draft) }).catch(() => {})
      }
      if (toClient) nav(backTo, { state: { tab: 'program' } })
      else setDraft(d => ({ ...d, forClient: ids.includes(d.forClient) ? null : d.forClient }))
    }
    save(draft).then(() => openSendProgram(draft, programBundle(S, draft), toClient ? forClient : null, sent))
  }
  const duplicate = () => {
    const copy = { ...structuredClone(draft), id: newProgram().id, name: (draft.name.trim() || 'Program') + ' (copy)' }
    programApi.save({ id: copy.id, name: copy.name, note: copy.note, forClient: copy.forClient || '', bundle: programBundle(S, copy) })
      .then(r => { toast('Duplicated'); nav('/trainer/program/' + encodeURIComponent(r.program.id)) })
      .catch(e => toast(e.message))
  }
  const del = () => confirmSheet({
    title: `Delete “${draft.name.trim() || 'this program'}”?`,
    message: 'It leaves your library. Clients who were sent it keep their copy.',
    confirmText: 'Delete', danger: true,
    onConfirm: () => {
      dirty.current = false
      const done = () => { toast('Program deleted'); nav('/trainer/programs') }
      if (!meta) { done(); return }
      programApi.remove(draft.id).then(done).catch(e => toast(e.message))
    }
  })
  const statusText = { saved: meta ? 'Saved' : 'Not saved yet', saving: 'Saving…', dirty: 'Editing…', error: 'Not saved' }[status]

  return <div className="narrow">
    <div className="hdr" style={{ marginBottom: 8 }}>
      <Button size="sm" className="back-btn" icon="chevronLeft" onClick={() => nav(backTo, forId ? { state: { tab: 'program' } } : undefined)}>{forClient?.name || (forId ? 'Client' : 'Programs')}</Button>
      <span className={'pg-status ' + status} role="status">{forClient?.name ? `For ${forClient.name} · ` : ''}{statusText}</span>
    </div>
    <input className="pg-title" value={draft.name} maxLength={60} placeholder="Name this program" aria-label="Program name"
      autoFocus={pid === 'new'} onChange={e => { const v = e.target.value; change(d => { d.name = v }) }} />
    <div className="pg-weeks">
      <span>Runs for</span>
      <Stepper value={draft.weeks || 8} min={1} max={BLOCK_WEEKS_MAX} decimal={false} ariaLabel="Weeks"
        onChange={v => change(d => { d.weeks = v })} />
      <span>{(draft.weeks || 8) === 1 ? 'week' : 'weeks'}</span>
      {draft.forClient && !meta?.assigned && <span className="pg-draft">Draft{forClient?.name ? ' for ' + forClient.name.split(' ')[0] : ''}</span>}
    </div>
    <div className="pg-sub">{plural(draft.days.length, 'day', 'days')} · {plural(total, 'exercise', 'exercises')}
      {meta?.updated ? ' · edited ' + fmtDate(new Date(meta.updated).toISOString().slice(0, 10), true) : ''}</div>
    <textarea className="input pg-note" rows={2} maxLength={1000} value={draft.note}
      placeholder="What it’s for and how to run it: goal, days per week, how to progress. Goes along with it."
      onChange={e => { const v = e.target.value; change(d => { d.note = v }) }} />

    {draft.days.map((day, i) => <Day key={day.id} day={day} n={i + 1} count={draft.days.length} unit={unit} speedUnit={speedUnit}
      edit={editDay(day.id)}
      onMove={dir => change(d => { const [x] = d.days.splice(i, 1); d.days.splice(i + dir, 0, x) })}
      onCopy={() => change(d => { d.days.splice(i + 1, 0, copyDay(day, (day.name || 'Day ' + (i + 1)) + ' (copy)')) })}
      onRemove={() => confirmSheet({
        title: `Delete ${day.name || 'this day'}?`, message: day.ex.length ? `Its ${plural(day.ex.length, 'exercise', 'exercises')} go with it.` : 'It has no exercises yet.',
        confirmText: 'Delete', danger: true, onConfirm: () => change(d => { d.days.splice(i, 1) })
      })} />)}

    <Button icon="plus" onClick={() => change(d => { d.days.push(newDay(d.days.length + 1)) })}>Add a day</Button>

    <div className="pg-send">
      {forClient ? <>
        <Button variant="primary" icon="check" disabled={!total} onClick={() => send(true)}>Set for {forClient.name || 'this client'}</Button>
        <div style={{ height: 8 }} />
        <Button variant="ghost" icon="share" disabled={!total} onClick={() => send(false)}>Set for other clients</Button>
      </> : <Button variant="primary" icon="check" disabled={!total} onClick={() => send(false)}>Set for clients</Button>}
      {!total && <div className="dim small" style={{ marginTop: 8, textAlign: 'center' }}>Add an exercise to set it.</div>}
    </div>
    <div style={{ height: 10 }} />
    <Button icon="copy" disabled={!meta} onClick={duplicate}>Duplicate program</Button>
    <div style={{ height: 10 }} />
    <Button variant="danger" onClick={del}>Delete program</Button>
  </div>
}
