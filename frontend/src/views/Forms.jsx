import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useUI } from '../store/useUI.js'
import { todayISO } from '../lib/format.js'
import {
  formsApi, FIELD_KINDS, kindOf, newField, newForm, copyField, SCREEN_FLAGS, SCREEN_ROLES,
  answerText, exportColumns, responsesCsv, responsesPrintHTML, exportName, sentAt, downloadText, printDocument,
} from '../lib/forms.js'
import { confirmSheet, menuSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button, Segmented, Switch, BackButton } from '../components/ui.jsx'

// Klora Fitness: the trainer's own forms (api/forms.js). She lays out the questions, publishes
// the form, and her clients fill it in on the phone app; every answer comes back here, to read
// or to take away as a CSV or a PDF. Like the rest of her side, English-only.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/* --------------------------------------------------------------- library -- */

export default function Forms() {
  const nav = useNavigate()
  const [list, setList] = useState(null)
  const [error, setError] = useState(null)
  const load = () => formsApi.list().then(d => { setList(d.forms); setError(null) }).catch(e => setError(e.message))
  useEffect(() => { load() }, [])

  return <div className="narrow wide fm-library">
    <BackButton label="Home" onClick={() => nav('/home')} />
    <div className="hdr">
      <div><h1>Forms</h1>
        <div className="sub">{list ? (list.length ? `${plural(list.length, 'form', 'forms')} · ${plural(list.filter(f => f.published).length, 'published', 'published')}` : 'What your clients fill in on the app') : 'Loading your forms…'}</div></div>
      <div className="hdr-actions"><Button size="sm" variant="tinted" icon="plus" onClick={() => nav('/trainer/forms/new')}>New form</Button></div>
    </div>
    {error && <div className="card small" style={{ color: 'var(--red)' }}>Couldn’t load your forms: {error}
      <div style={{ marginTop: 10 }}><Button size="sm" onClick={load}>Try again</Button></div></div>}
    {list && !list.length && <div className="tr-empty">
      <div className="kl-weights" aria-hidden="true"><span className="rk rk-lilac" /><span className="rk rk-butter" /><span className="rk rk-mint" /><span className="rk rk-rose" /></div>
      <h3>No forms yet</h3>
      <p>A weekly check-in, a nutrition log, a consultation: write the questions, publish it, and your clients fill it in on the app. Answers come back here, ready to export.</p>
      <Button variant="primary" icon="plus" onClick={() => nav('/trainer/forms/new')}>Build a form</Button>
    </div>}
    {!!list?.length && <FormGroups list={list} card={f => <button key={f.id} className="pg-card fm-card" onClick={() => nav('/trainer/forms/' + encodeURIComponent(f.id))}>
        <span className="fm-tags">
          <span className={'fm-state ' + (f.published ? 'on' : 'draft')}>{f.published ? 'Published' : 'Draft'}</span>
          {f.onboarding && <span className="fm-state signup"><Icon name="flag" />Sign-up</span>}
        </span>
        <span className="pg-card-t">{f.title}</span>
        <span className="pg-card-s">{plural(f.fields.filter(x => x.type !== 'heading').length, 'question', 'questions')} · {f.repeat ? 'answered again and again' : 'answered once'}</span>
        {f.description && <span className="pg-card-n">{f.description}</span>}
        <span className="fm-count"><Icon name="clipboard" />{f.responses ? plural(f.responses, 'answer', 'answers') : 'No answers yet'}</span>
      </button>} />}
  </div>
}

// The sign-up forms first, in the order a new client fills them in (oldest first, as the server
// takes them: api/forms.js onboardingForms), then the rest.
function FormGroups({ list, card }) {
  const signup = list.filter(f => f.onboarding).sort((a, b) => a.created - b.created)
  const rest = list.filter(f => !f.onboarding)
  if (!signup.length) return <div className="fm-list">{rest.map(card)}</div>
  return <>
    <h4 className="sec">Sign-up · new clients fill these in, in this order, before they start</h4>
    <div className="fm-list">{signup.map(card)}</div>
    {!!rest.length && <><h4 className="sec">Other forms</h4><div className="fm-list">{rest.map(card)}</div></>}
  </>
}

/* ---------------------------------------------------------------- editor -- */

export function FormEdit() {
  const { fid } = useParams()
  const nav = useNavigate()
  const toast = useUI(s => s.toast)
  const [form, setForm] = useState(null)
  const [count, setCount] = useState(0)
  const [error, setError] = useState(null)
  const [status, setStatus] = useState('saved')
  const [tab, setTab] = useState('questions')
  const dirty = useRef(false), latest = useRef(null), saved = useRef(null), here = useRef(true)
  latest.current = form

  useEffect(() => {
    if (latest.current && latest.current.id === fid) return
    dirty.current = false
    if (fid === 'new') { setForm(newForm()); return }
    formsApi.list().then(d => {
      const f = d.forms.find(x => x.id === fid)
      if (!f) { setError('It may have been deleted.'); return }
      const { responses, ...rest } = f
      setForm(rest); setCount(responses)
    }).catch(e => setError(e.message))
  }, [fid])

  const save = f => {
    if (!f || f === saved.current || !f.title.trim()) return Promise.resolve()
    saved.current = f
    if (here.current) setStatus('saving')
    return formsApi.save(f).then(r => {
      if (!here.current) return
      setStatus(latest.current === f ? 'saved' : 'dirty')
      // The server gives a new form its id; the page moves to its address once.
      if (!f.id) { setForm(x => ({ ...x, id: r.form.id })); nav('/trainer/forms/' + encodeURIComponent(r.form.id), { replace: true }) }
    }).catch(e => { saved.current = null; if (here.current) setStatus('error'); toast('Couldn’t save: ' + e.message) })
  }
  useEffect(() => {
    if (!dirty.current || !form) return
    setStatus('dirty')
    const h = setTimeout(() => save(form), 700)
    return () => clearTimeout(h)
  }, [form])
  useEffect(() => () => { here.current = false; if (dirty.current) save(latest.current) }, [])

  const change = fn => { dirty.current = true; setForm(f => { const n = structuredClone(f); fn(n); return n }) }
  const editField = i => fn => change(f => fn(f.fields[i]))

  if (error) return <div className="narrow">
    <BackButton label="Forms" onClick={() => nav('/trainer/forms')} />
    <div className="card small" style={{ color: 'var(--red)' }}>Couldn’t open this form: {error}</div>
  </div>
  if (!form) return <div className="narrow"><BackButton label="Forms" onClick={() => nav('/trainer/forms')} /><div className="sub">Loading…</div></div>

  const addField = at => menuSheet({
    title: 'Add a question',
    items: FIELD_KINDS.map(k => ({ icon: k.icon, label: k.label, onClick: () => change(f => { f.fields.splice(at ?? f.fields.length, 0, newField(k.type)) }) })),
  })
  const publish = on => {
    if (on && !form.title.trim()) { toast('Give the form a title first'); return }
    if (on && !form.fields.some(x => x.type !== 'heading')) { toast('Add a question first'); return }
    change(f => { f.published = on })
    toast(on ? 'Published. It’s in your clients’ app now' : 'Back to a draft. Clients no longer see it')
  }
  const del = () => confirmSheet({
    title: `Delete “${form.title.trim() || 'this form'}”?`,
    message: count ? `It leaves your clients’ app. The ${plural(count, 'answer', 'answers')} already sent stay on each client’s page.` : 'It leaves your clients’ app.',
    confirmText: 'Delete', danger: true,
    onConfirm: () => {
      dirty.current = false
      const done = () => { toast('Form deleted'); nav('/trainer/forms') }
      if (!form.id) return done()
      formsApi.remove(form.id).then(done).catch(e => toast(e.message))
    },
  })
  const statusText = { saved: form.id ? 'Saved' : 'Not saved yet', saving: 'Saving…', dirty: 'Editing…', error: 'Not saved' }[status]

  return <div className="narrow fm-edit">
    <div className="hdr" style={{ marginBottom: 8 }}>
      <BackButton label="Forms" onClick={() => nav('/trainer/forms')} className="inline" />
      <span className={'pg-status ' + status} role="status">{statusText}</span>
    </div>
    <input className="pg-title" value={form.title} maxLength={120} placeholder="Name this form" aria-label="Form title"
      autoFocus={fid === 'new'} onChange={e => { const v = e.target.value; change(f => { f.title = v }) }} />
    <textarea className="input pg-note" rows={2} maxLength={1000} value={form.description} style={{ marginTop: 10 }}
      placeholder="What it’s for, shown at the top of the form in the app" onChange={e => { const v = e.target.value; change(f => { f.description = v }) }} />

    <div className={'fm-pub' + (form.published ? ' on' : '')}>
      <div className="fm-pub-m">
        <b>{form.published ? 'Published' : 'Draft'}</b>
        <span>{form.published ? 'Your clients see it in the app and can fill it in.' : 'Only you can see it. Publish it when it’s ready.'}</span>
      </div>
      <Switch checked={form.published} onChange={publish} aria-label="Published" />
    </div>
    <div className={'fm-pub signup' + (form.onboarding ? ' on' : '')}>
      <div className="fm-pub-m">
        <b>Part of sign-up</b>
        <span>{form.onboarding
          ? 'New clients fill it in before they start, after the sign-up forms made before it. Clients already signed up see it in their forms.'
          : 'An ordinary form, there to fill in whenever. Turn this on to have new clients fill it in before they start.'}</span>
      </div>
      <Switch checked={!!form.onboarding} onChange={v => change(f => { f.onboarding = v })} aria-label="Part of sign-up" />
    </div>
    <div className="fm-row">
      <span>Clients answer it</span>
      <Segmented className="seg-inline" value={form.repeat ? 'repeat' : 'once'} onChange={v => change(f => { f.repeat = v === 'repeat' })}
        options={[{ value: 'once', label: 'Once' }, { value: 'repeat', label: 'Again and again' }]} />
    </div>

    <Segmented className="fm-tabs" value={tab} onChange={setTab}
      options={[{ value: 'questions', label: plural(form.fields.filter(x => x.type !== 'heading').length, 'question', 'questions') }, { value: 'answers', label: count ? plural(count, 'answer', 'answers') : 'Answers' }]} />

    {tab === 'questions' ? <>
      {form.builtin === 'screening' && <p className="fm-note"><Icon name="info" />Questions marked for the screening read-out feed the summary on each client’s page: whether they need medical clearance first, and their risk factors. Rewrite them freely; the marks keep the read-out working.</p>}
      <ol className="fm-fields">{form.fields.map((field, i) => <FieldCard key={field.id} field={field} n={i} count={form.fields.length}
        screening={!!form.onboarding || form.fields.some(x => x.flag || x.role)}
        edit={editField(i)}
        onMove={dir => change(f => { const [x] = f.fields.splice(i, 1); f.fields.splice(i + dir, 0, x) })}
        onCopy={() => change(f => { f.fields.splice(i + 1, 0, copyField(field)) })}
        onRemove={() => change(f => { f.fields.splice(i, 1) })} />)}</ol>
      <Button icon="plus" onClick={() => addField()}>Add a question</Button>
      <div style={{ height: 24 }} />
      <Button variant="danger" onClick={del}>Delete form</Button>
    </> : form.id ? <Answers form={form} onCount={setCount} /> : <div className="muted small">Save the form first.</div>}
  </div>
}

function FieldCard({ field, n, count, edit, onMove, onCopy, onRemove, screening }) {
  // The question box is as tall as its text, and grows as it is typed.
  const grow = useRef(null)
  useLayoutEffect(() => {
    const el = grow.current
    if (!el) return
    const fit = () => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 2 + 'px' }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [field.label])
  const kind = kindOf(field.type)
  const heading = field.type === 'heading'
  const changeKind = () => menuSheet({
    title: 'Change the question to',
    items: FIELD_KINDS.map(k => ({ icon: k.icon, label: k.label, onClick: () => edit(f => {
      const fresh = newField(k.type)
      f.type = k.type
      for (const key of ['options', 'min', 'max', 'required', 'flag', 'flagText', 'role']) delete f[key]
      Object.assign(f, ...['options', 'min', 'max'].filter(key => fresh[key] != null).map(key => ({ [key]: fresh[key] })))
    }) })),
  })
  return <li className={'fm-field' + (heading ? ' heading' : '')}>
    <div className="fm-field-h">
      <button type="button" className="fm-kind" onClick={changeKind}><Icon name={kind.icon} />{kind.label}<Icon name="chevronDown" /></button>
      <span className="grow" />
      <button className="iconbtn sm" disabled={n === 0} onClick={() => onMove(-1)} aria-label="Move up"><Icon name="chevronUp" /></button>
      <button className="iconbtn sm" disabled={n === count - 1} onClick={() => onMove(1)} aria-label="Move down"><Icon name="chevronDown" /></button>
      <button className="iconbtn sm" onClick={onCopy} aria-label="Duplicate question"><Icon name="copy" /></button>
      <button className="iconbtn sm" onClick={onRemove} aria-label="Delete question"><Icon name="trash" /></button>
    </div>
    {/* A question wraps rather than scrolls out of sight: some (the screening's) are long. */}
    <textarea className={'input fm-label' + (heading ? ' heading' : '')} value={field.label} maxLength={300}
      rows={1} ref={grow}
      placeholder={heading ? 'Section title' : field.type === 'agree' ? 'What they agree to, e.g. I am 18 years or older' : 'The question'}
      aria-label={heading ? 'Section title' : 'Question ' + (n + 1)}
      onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
      onChange={e => { const v = e.target.value.replace(/\s*\n\s*/g, ' '); edit(f => { f.label = v }) }} />
    {heading
      // A section's text can be long (an agreement): a box that grows with it, a blank line a new paragraph.
      ? <textarea className="input fm-help" value={field.help || ''} maxLength={4000} rows={Math.min(12, Math.max(1, Math.ceil((field.help || '').length / 90) + (field.help || '').split('\n').length - 1))}
        placeholder="Text under the title (optional). A blank line starts a new paragraph." aria-label="Text under the title"
        onChange={e => { const v = e.target.value; edit(f => { f.help = v }) }} />
      : <input className="input fm-help" value={field.help || ''} maxLength={500} placeholder="A hint under the question (optional)"
        aria-label="Hint" onChange={e => { const v = e.target.value; edit(f => { f.help = v }) }} />}

    {(field.type === 'choice' || field.type === 'multi') && <div className="fm-opts">
      {field.options.map((o, k) => <div key={k} className="fm-opt">
        <span className={'fm-opt-dot ' + field.type} aria-hidden="true" />
        <input className="input" value={o} maxLength={120} aria-label={'Option ' + (k + 1)}
          onChange={e => { const v = e.target.value; edit(f => { f.options[k] = v }) }} />
        <button className="iconbtn sm" disabled={field.options.length < 2} onClick={() => edit(f => { f.options.splice(k, 1) })} aria-label={'Remove option ' + (k + 1)}><Icon name="xmark" /></button>
      </div>)}
      <button type="button" className="fm-opt-add" onClick={() => edit(f => { f.options.push('Option ' + (f.options.length + 1)) })}><Icon name="plus" />Add an option</button>
    </div>}
    {(field.type === 'number' || field.type === 'scale') && <div className="fm-range">
      <label><span>{field.type === 'scale' ? 'From' : 'Lowest'}</span>
        <input className="input" inputMode="decimal" value={field.min ?? ''} placeholder="Any" onChange={e => { const v = e.target.value; edit(f => { f.min = v === '' ? undefined : +v }) }} /></label>
      <label><span>{field.type === 'scale' ? 'To' : 'Highest'}</span>
        <input className="input" inputMode="decimal" value={field.max ?? ''} placeholder="Any" onChange={e => { const v = e.target.value; edit(f => { f.max = v === '' ? undefined : +v }) }} /></label>
    </div>}
    {screening && <ScreenMark field={field} edit={edit} />}
    {!heading && <label className="fm-req"><Switch checked={!!field.required} onChange={v => edit(f => { f.required = v })} aria-label="Required" />
      <span>{field.type === 'agree' ? 'Must be ticked' : 'Required'}</span></label>}
  </li>
}

/** What the screening read-out takes a question as, for a form that has one. */
function ScreenMark({ field, edit }) {
  if (field.type === 'yesno') return <div className="fm-screen">
    <label><Icon name="shield" /><span>Screening</span>
      <select className="input" value={field.flag || ''} aria-label="Screening read-out"
        onChange={e => { const v = e.target.value; edit(f => { if (v) f.flag = v; else { delete f.flag; delete f.flagText } }) }}>
        <option value="">Not part of the read-out</option>
        {SCREEN_FLAGS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select></label>
    {field.flag && <label><span className="fm-screen-l">Read-out says</span>
      <input className="input" value={field.flagText || ''} maxLength={80} aria-label="Read-out wording"
        placeholder="e.g. Smokes (else the question itself)" onChange={e => { const v = e.target.value; edit(f => { f.flagText = v }) }} /></label>}
  </div>
  const roles = SCREEN_ROLES[field.type]
  if (!roles) return null
  return <div className="fm-screen">
    <label><Icon name="shield" /><span>Screening</span>
      <select className="input" value={field.role || ''} aria-label="Screening read-out"
        onChange={e => { const v = e.target.value; edit(f => { if (v) f.role = v; else delete f.role }) }}>
        <option value="">Not part of the read-out</option>
        {roles.map(([v, l]) => <option key={v} value={v}>Read as: {l}</option>)}
      </select></label>
  </div>
}

/* --------------------------------------------------------------- answers -- */

function Answers({ form, onCount }) {
  const toast = useUI(s => s.toast)
  const [data, setData] = useState(null)
  const [open, setOpen] = useState(null)
  useEffect(() => {
    formsApi.responses(form.id).then(d => { setData(d.responses); onCount(d.responses.length) }).catch(e => toast(e.message))
  }, [form.id])
  if (!data) return <div className="muted small">Loading answers…</div>
  if (!data.length) return <div className="tr-empty"><h3>No answers yet</h3>
    <p>{form.published ? 'They land here the moment a client sends the form from the app.' : 'Publish the form and your clients can fill it in on the app.'}</p></div>
  const cols = exportColumns(form, data)
  const shown = cols.slice(0, 3)
  const csv = () => { downloadText(responsesCsv(form, data), exportName(form.title, 'csv', todayISO())); toast('CSV saved') }
  const pdf = rs => printDocument(responsesPrintHTML(form, rs))
  return <>
    <div className="fm-export">
      <span>{plural(data.length, 'answer', 'answers')} from {plural(new Set(data.map(r => r.client.id)).size, 'client', 'clients')}</span>
      <Button size="sm" icon="download" onClick={csv}>Export CSV</Button>
      <Button size="sm" icon="share" onClick={() => pdf(data)}>Export PDF</Button>
    </div>
    <div className="fm-table-w">
      <table className="fm-table">
        <thead><tr><th>Client</th><th>Sent</th>{shown.map(c => <th key={c.id}>{c.label || 'Untitled'}</th>)}<th aria-label="Open" /></tr></thead>
        <tbody>{data.map(r => {
          const fields = new Map((r.fields || []).map(f => [f.id, f]))
          return <tr key={r.id} tabIndex={0} onClick={() => setOpen(r)} onKeyDown={e => { if (e.key === 'Enter') setOpen(r) }}>
            <td className="fm-who">{r.client.name || 'Client'}</td>
            <td className="fm-when">{sentAt(r.at)}</td>
            {shown.map(c => <td key={c.id}>{answerText(fields.get(c.id) || c, r.answers?.[c.id]) || <span className="dim">–</span>}</td>)}
            <td><Icon name="chevronRight" /></td>
          </tr>
        })}</tbody>
      </table>
    </div>
    {cols.length > shown.length && <p className="sect-f">Showing the first {shown.length} questions. Open an answer, or export, for all {cols.length}.</p>}
    {open && <ResponseView response={open} onClose={() => setOpen(null)} onPrint={() => pdf([open])} />}
  </>
}

/** One answered form, every question and answer in order. */
export function ResponseView({ response: r, onClose, onPrint, head = true }) {
  return <div className={head ? 'card fm-resp' : 'fm-resp bare'}>
    {head && <div className="row between">
      <div><h2 style={{ margin: 0 }}>{r.client?.name || r.title}</h2><div className="small muted">Sent {sentAt(r.at)}</div></div>
      <div className="row" style={{ gap: 6 }}>
        {onPrint && <Button size="sm" icon="share" onClick={onPrint}>PDF</Button>}
        {onClose && <button className="iconbtn sm" onClick={onClose} aria-label="Close"><Icon name="xmark" /></button>}
      </div>
    </div>}
    {(r.fields || []).map(f => f.type === 'heading'
      ? <h4 key={f.id} className="sec">{f.label}</h4>
      : <div key={f.id} className="tr-intake-line"><div className="small muted">{f.label}</div>
        <div className="tr-intake-a">{answerText(f, r.answers?.[f.id]) || <span className="dim">No answer</span>}</div></div>)}
  </div>
}

/** A client's answers to the trainer's forms, for their page's Forms tab. */
export function ClientFormAnswers({ responses, name }) {
  if (!responses?.length) return null
  const print = r => printDocument(responsesPrintHTML({ title: r.title, fields: r.fields }, [{ ...r, client: { name } }]))
  return <>
    <h4 className="sec">Answers to your forms</h4>
    {responses.map(r => <details key={r.id} className="card fm-client">
      <summary><span className="fm-client-t">{r.title}</span><span className="small muted">Sent {sentAt(r.at)}</span></summary>
      <ResponseView response={r} head={false} />
      <div style={{ marginTop: 10 }}><Button size="sm" icon="share" onClick={() => print(r)}>Export PDF</Button></div>
    </details>)}
  </>
}
