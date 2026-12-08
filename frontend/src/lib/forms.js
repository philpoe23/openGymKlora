// Klora: the trainer's own forms (api/forms.js): the calls her pages make, and the two ways an
// answer leaves the app, a CSV for a spreadsheet and a printable page for "Save as PDF". The
// export helpers are pure; `printDocument` and `downloadText` are the only DOM here.

import { api } from './api.js'

const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) })

export const formsApi = {
  list: () => api('/api/trainer/forms'),
  save: form => post('/api/trainer/form/save', { form }),
  remove: id => post('/api/trainer/form/delete', { id }),
  responses: id => api('/api/trainer/form/responses?id=' + encodeURIComponent(id)),
}

/** The kinds of field a form can hold, in the order the "add a question" menu offers them. */
export const FIELD_KINDS = [
  { type: 'short', label: 'Short answer', icon: 'pencil' },
  { type: 'long', label: 'Paragraph', icon: 'note' },
  { type: 'choice', label: 'One choice', icon: 'checkCircle' },
  { type: 'multi', label: 'Checkboxes', icon: 'list' },
  { type: 'yesno', label: 'Yes / no', icon: 'check' },
  { type: 'number', label: 'Number', icon: 'calculator' },
  { type: 'scale', label: 'Scale', icon: 'slider' },
  { type: 'date', label: 'Date', icon: 'calendar' },
  { type: 'agree', label: 'Tick to agree', icon: 'shield' },
  { type: 'heading', label: 'Section heading', icon: 'layout' },
]
/** What the screening read-out (api/screening.js) can take a question as: a yes/no as needing
 *  medical clearance first or as a risk factor, a number, date or choice as one of its measures. */
export const SCREEN_FLAGS = [
  { value: 'clearance', label: 'A yes means medical clearance first' },
  { value: 'risk', label: 'A yes is a risk factor' },
]
export const SCREEN_ROLES = {
  number: [
    ['weight', 'Weight (kg)'], ['height', 'Height (cm)'], ['waist', 'Waist (cm)'],
    ['minLight', 'Light exercise, minutes a week'], ['minModerate', 'Moderate exercise, minutes a week'], ['minVigorous', 'Vigorous exercise, minutes a week'],
    ['systolic', 'Blood pressure, top number (mmHg)'], ['diastolic', 'Blood pressure, bottom number (mmHg)'],
    ['cholTotal', 'Total cholesterol (mmol/L)'], ['hdl', 'HDL (mmol/L)'], ['ldl', 'LDL (mmol/L)'], ['triglycerides', 'Triglycerides (mmol/L)'],
    ['glucose', 'Fasting blood glucose (mmol/L)'],
  ],
  date: [['dob', 'Date of birth']],
  choice: [['sex', 'Sex (an answer starting F or M)']],
}

export const kindOf = type => FIELD_KINDS.find(k => k.type === type) || FIELD_KINDS[0]

const fid = () => 'f' + Math.random().toString(36).slice(2, 9)

/** A new question of a kind, ready to be labelled. */
export function newField(type) {
  const f = { id: fid(), type, label: '' }
  if (type === 'choice' || type === 'multi') f.options = ['Option 1', 'Option 2']
  if (type === 'scale') Object.assign(f, { min: 1, max: 10 })
  return f
}

export const newForm = () => ({ id: '', title: '', description: '', fields: [newField('short')], published: false, repeat: false, onboarding: false })

/** A copy of a question under a fresh id. */
export const copyField = f => ({ ...structuredClone(f), id: fid() })

/* ------------------------------------------------------------- export -- */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const pad = n => String(n).padStart(2, '0')
/** "2026-12-08 14:05", the moment an answer was sent, in the reader's own time. */
export const sentAt = at => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` }

/** One answer as text: "Yes", "Mon; Wed", "7 / 10", the date as written. '' for none. */
export function answerText(field, v) {
  if (v == null || v === '') return ''
  if (field.type === 'yesno') return v === true ? 'Yes' : v === false ? 'No' : ''
  if (field.type === 'agree') return v === true ? 'Agreed' : ''
  if (field.type === 'multi') return [].concat(v).join('; ')
  if (field.type === 'scale') return `${v} / ${field.max ?? 10}`
  if (field.type === 'date' && DAY.test(v)) return v
  return String(v)
}

/** The questions of a form and of every answer to it, in the form's order, then any an older
 *  answer has that the form has since lost; headings aside. Each answer keeps the fields it was
 *  sent against, so a question removed later still has its column. */
export function exportColumns(form, responses) {
  const cols = new Map()
  for (const f of form.fields || []) if (f.type !== 'heading') cols.set(f.id, f)
  for (const r of responses || []) for (const f of r.fields || []) if (f.type !== 'heading' && !cols.has(f.id)) cols.set(f.id, f)
  return [...cols.values()]
}

const csvCell = v => {
  const s = String(v ?? '')
  // A cell a spreadsheet would read as a formula is quoted with a leading apostrophe.
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s
  return /[",\n\r]/.test(safe) || safe !== s ? '"' + safe.replace(/"/g, '""') + '"' : safe
}

/** Every answer to a form as CSV: Client, Sent, then a column a question. */
export function responsesCsv(form, responses) {
  const cols = exportColumns(form, responses)
  const rows = [['Client', 'Sent', ...cols.map(c => c.label || 'Untitled question')]]
  for (const r of responses || []) {
    const fields = new Map((r.fields || []).map(f => [f.id, f]))
    rows.push([r.client?.name || '', sentAt(r.at), ...cols.map(c => answerText(fields.get(c.id) || c, r.answers?.[c.id]))])
  }
  return '﻿' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** A printable page of answers, one answer a page section, for the browser's Save as PDF. */
export function responsesPrintHTML(form, responses, { brand = 'Klora Fitness' } = {}) {
  const one = r => {
    const rows = (r.fields || form.fields || []).map(f => f.type === 'heading'
      ? `<h3>${esc(f.label)}</h3>${f.help ? `<p class="help">${esc(f.help)}</p>` : ''}`
      : `<div class="qa"><div class="q">${esc(f.label || 'Untitled question')}${f.required ? ' *' : ''}</div><div class="a">${esc(answerText(f, r.answers?.[f.id])) || '<span class="none">No answer</span>'}</div></div>`).join('')
    return `<section><header><h2>${esc(r.client?.name || 'Client')}</h2><div class="when">Sent ${esc(sentAt(r.at))}</div></header>${rows}</section>`
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(form.title)}</title><style>
  @page{margin:16mm}
  body{font:13px/1.45 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#2a1a22;margin:0}
  .top{border-bottom:2px solid #2a1a22;padding-bottom:10px;margin-bottom:18px}
  .brand{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#7a6470}
  h1{font-size:22px;margin:4px 0 0}
  .desc{color:#5a4a52;margin:6px 0 0}
  section{break-inside:avoid-page;page-break-after:always}
  section:last-child{page-break-after:auto}
  header{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px}
  h2{font-size:17px;margin:0}
  .when{color:#7a6470;font-size:12px}
  h3{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#7a6470;margin:16px 0 4px}
  .help{margin:0 0 6px;color:#5a4a52;white-space:pre-line}
  .qa{display:grid;grid-template-columns:40% 1fr;gap:12px;padding:7px 0;border-bottom:1px solid #eadde3;break-inside:avoid}
  .q{color:#5a4a52}
  .a{white-space:pre-wrap;font-weight:600}
  .none{color:#a8949f;font-weight:400}
  </style></head><body><div class="top"><div class="brand">${esc(brand)}</div><h1>${esc(form.title)}</h1>${form.description ? `<p class="desc">${esc(form.description)}</p>` : ''}</div>
  ${(responses || []).map(one).join('') || '<p>No answers yet.</p>'}</body></html>`
}

/** A file name from a form's title: "weekly-check-in-2026-12-08.csv". */
export const exportName = (title, ext, today) =>
  (String(title || 'form').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'form') + '-' + today + '.' + ext

/* ---------------------------------------------------------------- DOM -- */

export function downloadText(text, name, type = 'text/csv;charset=utf-8') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** Opens the print dialog on a page of HTML (→ Save as PDF), in a hidden frame. */
export function printDocument(html) {
  const ifr = document.createElement('iframe')
  ifr.setAttribute('aria-hidden', 'true')
  ifr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;'
  document.body.appendChild(ifr)
  const cleanup = () => { try { ifr.remove() } catch { /* gone */ } }
  const doc = ifr.contentWindow.document
  doc.open(); doc.write(html); doc.close()
  setTimeout(() => {
    const w = ifr.contentWindow
    if (!w) return cleanup()
    w.onafterprint = cleanup
    setTimeout(cleanup, 60000)
    w.focus()
    try { w.print() } catch { cleanup() }
  }, 150)
}
