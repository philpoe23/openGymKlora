import { useEffect, useMemo, useState } from 'react'
import { useUI } from '../store/useUI.js'
import { bookingApi, KIND_LABEL, LENGTHS, localStart, timeRange, groupByDay, bookingSummary, dayKey } from '../lib/bookings.js'
import { trainerApi } from '../lib/trainer.js'
import { useCheckins } from '../lib/use-realtime.js'
import { subscribe } from '../lib/realtime.js'
import { confirmSheet, menuSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button, Segmented } from '../components/ui.jsx'
import { Dropdown, DatePicker, timeOptions } from '../components/Pickers.jsx'
import { useStore } from '../store/useStore.js'
import { weekStartOf } from '../lib/format.js'

/* Klora: the trainer's bookings, under My plan. She opens times for gym sessions and consults
   (one-off or the same time each week); clients book them in the app, and she can book a client
   in herself. Live: any booking anywhere is a `bookings` event on the realtime stream. English
   only, like the rest of the trainer pages. */

const dayTitle = day => {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const today = dayKey(Date.now()), tomorrow = dayKey(Date.now() + 86400000)
  const label = date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
  return day === today ? 'Today · ' + label : day === tomorrow ? 'Tomorrow · ' + label : label
}

const TIMES = timeOptions(5, 22, 15)

function OpenSlotsForm({ onOpened }) {
  const toast = useUI(s => s.toast)
  const weekStart = useStore(s => weekStartOf(s.S))
  const [date, setDate] = useState(() => dayKey(Date.now() + 86400000))
  const [time, setTime] = useState('09:00')
  const [minutes, setMinutes] = useState(60)
  const [kind, setKind] = useState('session')
  const [repeat, setRepeat] = useState(0)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const go = ev => {
    ev.preventDefault()
    const start = localStart(date, time)
    if (!Number.isFinite(start)) { toast('Pick a date and a time'); return }
    if (start < Date.now()) { toast('That time has passed'); return }
    setBusy(true)
    bookingApi.open({ start, minutes, kind, note: note.trim(), repeat })
      .then(r => { toast(r.slots.length === 1 ? 'Slot opened' : `${r.slots.length} slots opened`); setNote(''); onOpened() })
      .catch(e => toast(e.message))
      .finally(() => setBusy(false))
  }
  return <form className="card" onSubmit={go}>
    <h2 style={{ margin: '0 0 4px' }}>Open a time</h2>
    <div className="muted small" style={{ marginBottom: 12 }}>Clients see open times in the app and book one themselves.</div>
    <Segmented value={kind} onChange={setKind} options={[{ value: 'session', label: 'Gym session' }, { value: 'consult', label: 'Consult' }]} />
    <div style={{ height: 12 }} />
    <div className="bk-form">
      <div className="bk-field bk-wide"><span>Date</span><DatePicker label="Date" value={date} min={dayKey(Date.now())} weekStart={weekStart} onChange={setDate} /></div>
      <div className="bk-field"><span>Start</span><Dropdown label="Start" value={time} options={TIMES} onChange={setTime} /></div>
      <div className="bk-field"><span>Length</span><Dropdown label="Length" value={minutes} onChange={setMinutes}
        options={LENGTHS.map(m => ({ value: m, label: m < 60 || m % 60 ? `${m} min` : `${m / 60} h` }))} /></div>
      <div className="bk-field bk-wide"><span>Repeat</span><Dropdown label="Repeat" value={repeat} onChange={setRepeat}
        options={[{ value: 0, label: 'Just this once' }, ...[1, 2, 3, 4, 6, 8, 12].map(n => ({ value: n, label: `Every week, ${n + 1} weeks` }))]} /></div>
      <label className="bk-wide">Note for clients (optional)<input className="input" maxLength={200} placeholder="e.g. Upstairs studio, bring a towel" value={note} onChange={e => setNote(e.target.value)} /></label>
    </div>
    <div style={{ height: 12 }} />
    <Button type="submit" variant="primary" icon="plus" disabled={busy}>{repeat ? `Open ${repeat + 1} slots` : 'Open slot'}</Button>
  </form>
}

export default function TrainerBookings() {
  const toast = useUI(s => s.toast)
  const [slots, setSlots] = useState(null)
  const [error, setError] = useState(null)
  const [clients, setClients] = useState([])
  const [which, setWhich] = useState('upcoming')
  const [kind, setKind] = useState('all')
  const [adding, setAdding] = useState(false)
  const load = () => bookingApi.list().then(d => { setSlots(d.slots || []); setError(null) }).catch(e => setError(e.message))
  useEffect(() => {
    load()
    trainerApi.clients().then(d => setClients((d.clients || []).filter(c => !c.disabled))).catch(() => {})
  }, [])
  useCheckins(load, () => false)   // re-read on (re)connect; check-ins themselves are not ours
  useEffect(() => subscribe('bookings', () => load()), [])

  const now = Date.now()
  const shown = useMemo(() => (slots || []).filter(s => kind === 'all' || s.kind === kind), [slots, kind])
  const days = groupByDay(shown, now, which)
  const sum = bookingSummary(slots || [], now)

  const bookIn = s => menuSheet({
    title: 'Book a client in',
    subtitle: `${KIND_LABEL[s.kind]} · ${new Date(s.start).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${timeRange(s.start, s.minutes)}`,
    items: clients.length ? clients.map(c => ({ icon: 'person', label: c.name, onClick: () => bookingApi.assign(s.id, c.id).then(() => { toast(`${c.name} is booked in`); load() }).catch(e => toast(e.message)) }))
      : [{ icon: 'info', label: 'No clients yet', disabled: true }]
  })
  const free = s => confirmSheet({
    title: `Cancel ${s.clientName}’s booking?`,
    message: 'The time opens again for other clients to book.',
    confirmText: 'Cancel booking', danger: true,
    onConfirm: () => bookingApi.assign(s.id, null).then(() => { toast('Booking cancelled'); load() }).catch(e => toast(e.message))
  })
  const remove = s => confirmSheet({
    title: 'Remove this time?',
    message: s.client ? `${s.clientName} is booked in. They lose the booking.` : 'Clients can no longer book it.',
    confirmText: 'Remove', danger: true,
    onConfirm: () => bookingApi.remove(s.id).then(() => { toast('Removed'); load() }).catch(e => toast(e.message))
  })

  return <div>
    <div className="tiles" style={{ marginBottom: 12 }}>
      <div className="tile"><div className="l">Booked, next 7 days</div><div className="v">{slots ? sum.thisWeek : '–'}</div></div>
      <div className="tile"><div className="l">Booked ahead</div><div className="v">{slots ? sum.booked : '–'}</div></div>
      <div className="tile"><div className="l">Open times</div><div className="v">{slots ? sum.open : '–'}</div></div>
      <div className="tile"><div className="l">Clients</div><div className="v">{clients.length}</div></div>
    </div>

    {/* On a phone the form opens from a button; on a computer it stays docked beside the diary
        (klora.css .bk-layout), so opening a run of times never scrolls the list away. */}
    <div className="bk-layout">
    <aside className="bk-side">
      <div className={'bk-formwrap' + (adding ? ' on' : '')}>
        <OpenSlotsForm onOpened={load} />
        <Button className="bk-done" variant="ghost" onClick={() => setAdding(false)}>Done</Button>
      </div>
      {!adding && <Button className="bk-toggle" variant="primary" icon="plus" onClick={() => setAdding(true)}>Open times for booking</Button>}
    </aside>
    <div className="bk-main">

    <div className="bk-filters">
      <Segmented className="seg-inline" value={which} onChange={setWhich} options={[{ value: 'upcoming', label: 'Upcoming' }, { value: 'past', label: 'Past week' }]} />
      <Segmented className="seg-inline" value={kind} onChange={setKind} options={[{ value: 'all', label: 'All' }, { value: 'session', label: 'Gym sessions' }, { value: 'consult', label: 'Consults' }]} />
    </div>

    {error && <div className="card small" style={{ color: 'var(--red)', marginTop: 12 }}>Couldn’t load the bookings: {error}
      <div style={{ marginTop: 10 }}><Button size="sm" onClick={load}>Try again</Button></div></div>}
    {slots && !days.length && <div className="tr-empty" style={{ marginTop: 14 }}>
      <h3>{which === 'past' ? 'Nothing in the past week' : 'No times open yet'}</h3>
      <p>{which === 'past' ? 'Sessions and consults from the last seven days show here.' : 'Open a few times for gym sessions or consults. Clients book them from the Klora app.'}</p>
    </div>}

    {days.map(g => <section key={g.day}>
      <div className="bk-day">{dayTitle(g.day)}</div>
      <div className="bk-list">
        {g.slots.map(s => <div key={s.id} className={'bk-row' + (s.client ? '' : ' open')}>
          <div className="bk-time">{timeRange(s.start, s.minutes)}</div>
          <div className="bk-m">
            <div className="bk-who">{s.client ? s.clientName : <span className="muted">Open</span>}</div>
            <div className="bk-sub">{s.minutes} min{s.client && s.by === 'trainer' ? ' · booked by you' : s.client ? ' · booked in the app' : ''}{s.note ? ' · ' + s.note : ''}</div>
          </div>
          <span className={'bk-kind ' + s.kind}>{KIND_LABEL[s.kind]}</span>
          {which === 'upcoming' && <div className="bk-acts">
            {s.client
              ? <button className="iconbtn" onClick={() => free(s)} aria-label={`Cancel ${s.clientName}’s booking`} title="Cancel the booking"><Icon name="xmark" /></button>
              : <button className="iconbtn" onClick={() => bookIn(s)} aria-label="Book a client in" title="Book a client in"><Icon name="person" /></button>}
            <button className="iconbtn" onClick={() => remove(s)} aria-label="Remove this time" title="Remove this time"><Icon name="trash" /></button>
          </div>}
        </div>)}
      </div>
    </section>)}
    </div>
    </div>
  </div>
}
