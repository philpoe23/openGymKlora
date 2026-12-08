import { api } from './api.js'

/* Klora bookings, the trainer's side: the time slots she opens for gym sessions and consults, and
 * who booked them (the server's api/bookings.js). Clients book from the app; she can book one in
 * from here too. Pure helpers below the API wrapper, tested beside it. */

const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) })

export const bookingApi = {
  list: () => api('/api/trainer/bookings'),
  open: ({ start, minutes, kind, note, repeat }) => post('/api/trainer/bookings/slots', { start, minutes, kind, note, repeat }),
  remove: id => post('/api/trainer/bookings/remove', { id }),
  assign: (id, client) => post('/api/trainer/bookings/assign', { id, client: client || '' })
}

export const KIND_LABEL = { session: 'Gym session', consult: 'Consult' }
export const LENGTHS = [30, 45, 60, 75, 90, 120]

const pad = n => String(n).padStart(2, '0')
/** The local calendar day of epoch ms `t`, 'YYYY-MM-DD'. */
export const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }

/** Epoch ms of a local date ('YYYY-MM-DD') and time ('HH:MM'); NaN when either is not one. */
export function localStart(date, time) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || ''), tm = /^(\d{1,2}):(\d{2})$/.exec(time || '')
  if (!dm || !tm) return NaN
  const [h, m] = [+tm[1], +tm[2]]
  if (h > 23 || m > 59) return NaN
  return new Date(+dm[1], +dm[2] - 1, +dm[3], h, m).getTime()
}

/** '9:30 am – 10:30 am' style, in the browser's locale. */
export function timeRange(start, minutes, locale) {
  const f = t => new Date(t).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  return f(start) + ' – ' + f(start + minutes * 60000)
}

/** Slots in day order, as `[{ day, slots }]`, filtered to 'upcoming' (not yet ended) or 'past'. */
export function groupByDay(slots, now, which = 'upcoming') {
  const keep = s => which === 'past' ? s.start + s.minutes * 60000 <= now : s.start + s.minutes * 60000 > now
  const sorted = slots.filter(keep).sort((a, b) => which === 'past' ? b.start - a.start : a.start - b.start)
  const out = []
  for (const s of sorted) {
    const day = dayKey(s.start)
    if (!out.length || out[out.length - 1].day !== day) out.push({ day, slots: [] })
    out[out.length - 1].slots.push(s)
  }
  return out
}

/** The counts over the header: booked and open slots ahead, and bookings in the next 7 days. */
export function bookingSummary(slots, now) {
  const ahead = slots.filter(s => s.start > now)
  const week = now + 7 * 86400000
  return {
    booked: ahead.filter(s => s.client).length,
    open: ahead.filter(s => !s.client).length,
    thisWeek: ahead.filter(s => s.client && s.start < week).length
  }
}
