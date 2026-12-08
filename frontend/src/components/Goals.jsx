import { useState } from 'react'
import { t } from '../lib/i18n.js'
import { fmtDate, exerciseNameText, todayISO, isoOf } from '../lib/format.js'
import { EXIDX, isCardio } from '../lib/exercises.js'
import { defaultConfig, modeOf, isBw } from '../lib/history.js'
import { sortedGoals, goalTargetText, goalBestText, parseHold, parseMinutes, goalTarget } from '../lib/goals.js'
import { exercisePicker, confirmSheet } from '../sheets.jsx'
import { useUI } from '../store/useUI.js'
import { Button, Segmented, NumberField } from './ui.jsx'
import { DatePicker } from './Pickers.jsx'
import Icon from './Icon.jsx'

/* Klora: PB goals (lib/goals.js). One card for a list of goals with how far along each is, read
   from `workouts`; the editor sheet sets one. Used on the trainer's client page (she edits any)
   and on Home for your own. `canEdit(goal)` decides whether a row opens the editor; `onSave`
   and `onDelete` return promises (the server keeps goals: api/training.js). */

const KINDS = [
  { value: 'lift', label: 'Lift' }, { value: 'reps', label: 'Reps' },
  { value: 'hold', label: 'Hold' }, { value: 'cardio', label: 'Cardio' },
]
const KIND_ICON = { lift: 'barbell', reps: 'pullup', hold: 'timer', cardio: 'figureRun' }

export const goalExName = g => (EXIDX[g.ex] ? exerciseNameText(EXIDX[g.ex]) : g.exName || t('Custom exercise'))

// What a freshly picked exercise is most likely measured by.
function kindFor(ex) {
  if (isCardio(ex)) return 'cardio'
  const mode = modeOf(defaultConfig(ex.id))
  if (mode === 'cardio') return 'cardio'
  if (mode === 'time') return 'hold'
  return isBw({ id: ex.id }) ? 'reps' : 'lift'
}

export default function GoalsCard({ goals, workouts, unit = 'kg', who, canEdit = () => true, onSave, onDelete, title, empty }) {
  const rows = sortedGoals(goals, workouts, unit)
  const open = goal => goalSheet({ goal, unit, onSave, onDelete })
  return <div className="card goals">
    <div className="goals-h">
      <h2>{title || t('Goals')}</h2>
      {onSave && <Button size="sm" icon="plus" onClick={() => goalSheet({ goal: null, unit, onSave })}>{t('Add goal')}</Button>}
    </div>
    {!rows.length && <p className="goals-empty">{empty || t('No goals yet. Pick a lift, a rep or hold PB, or a run to aim for.')}</p>}
    {!!rows.length && <ul className="goals-list">{rows.map(({ goal: g, p }) => {
      const best = goalBestText(g, p, unit)
      const editable = onSave && canEdit(g)
      const Row = editable ? 'button' : 'div'
      return <li key={g.id}>
        <Row type={editable ? 'button' : undefined} className={'goal' + (p.done ? ' done' : '')} onClick={editable ? () => open(g) : undefined}>
          <span className="goal-i" aria-hidden="true"><Icon name={p.done ? 'trophy' : KIND_ICON[g.kind]} /></span>
          <span className="goal-m">
            <span className="goal-t"><span className="goal-ex">{goalExName(g)}</span><b>{goalTargetText(g, unit)}</b></span>
            <span className="goal-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.pct * 100)}
              aria-label={t('{0}% of the way', Math.round(p.pct * 100))}><i style={{ transform: `translateX(${Math.max(p.pct * 100, p.pct > 0 ? 4 : 0) - 100}%)` }} /></span>
            <span className="goal-s">
              {p.done ? t('Reached {0}', fmtDate(p.doneOn, true)) : best ? best : t('Nothing logged yet')}
              {!p.done && g.due ? ' · ' + t('by {0}', fmtDate(g.due, true)) : ''}
              {who ? ' · ' + who(g) : ''}
            </span>
            {g.note && <span className="goal-note">{g.note}</span>}
          </span>
          {editable && <Icon name="chevronRight" className="goal-go" />}
        </Row>
      </li>
    })}</ul>}
  </div>
}

function GoalSheet({ goal, unit, onSave, onDelete, close }) {
  const toast = useUI(s => s.toast)
  const [g, setG] = useState(() => goal ? { ...goal } : { kind: 'lift', r: 1, unit })
  const [hold, setHold] = useState(() => goal?.sec ? Math.floor(goal.sec / 60) + ':' + String(goal.sec % 60).padStart(2, '0') : '')
  const [time, setTime] = useState(() => goal?.min ? Math.floor(goal.min) + ':' + String(Math.round((goal.min % 1) * 60)).padStart(2, '0') : '')
  const [busy, setBusy] = useState(false)
  const set = patch => setG(x => ({ ...x, ...patch }))
  const pick = () => {
    const picker = exercisePicker(ex => {
      picker.close()
      set({ ex: ex.id, exName: exerciseNameText(ex), ...(g.ex ? {} : { kind: kindFor(ex) }) })
    }, { title: t('Goal exercise') })
  }
  // A goal set in the other unit is shown, and saved again, in this one.
  const w = g.kind === 'lift' && g.w ? goalTarget(g, unit) : g.w
  const save = async () => {
    const out = { id: g.id, kind: g.kind, ex: g.ex, exName: g.exName, due: g.due || undefined, note: g.note || undefined }
    if (!out.ex) return toast(t('Pick an exercise first'))
    if (g.kind === 'lift') { if (!(w > 0)) return toast(t('Give the weight to lift')); Object.assign(out, { w, r: g.r || 1, unit }) }
    if (g.kind === 'reps') { if (!(g.r > 0)) return toast(t('Give the number of reps')); out.r = g.r }
    if (g.kind === 'hold') { const sec = parseHold(hold); if (!sec) return toast(t('Give the time as m:ss')); out.sec = sec }
    if (g.kind === 'cardio') {
      if (!(g.km > 0)) return toast(t('Give the distance'))
      out.km = g.km
      if (time.trim()) { const min = parseMinutes(time); if (!min) return toast(t('Give the time as mm:ss')); out.min = min }
    }
    setBusy(true)
    try { await onSave(out); close() } catch (e) { toast(e.message) } finally { setBusy(false) }
  }
  const remove = () => confirmSheet({
    title: t('Delete this goal?'), message: goalExName(goal) + ' · ' + goalTargetText(goal, unit),
    confirmText: t('Delete'), danger: true,
    onConfirm: () => onDelete(goal).then(close).catch(e => toast(e.message)),
  })

  return <div className="goal-ed">
    <h3>{goal ? t('Edit goal') : t('New goal')}</h3>
    <button type="button" className="input goal-ed-ex" onClick={pick}>
      {g.ex ? <span>{goalExName(g)}</span> : <span className="dim">{t('Pick an exercise')}</span>}
      <Icon name="chevronRight" />
    </button>
    <Segmented className="goal-ed-kind" value={g.kind} onChange={kind => set({ kind })} options={KINDS.map(k => ({ ...k, label: t(k.label) }))} />

    {g.kind === 'lift' && <div className="goal-ed-row">
      <label><span>{t('Weight')} ({unit})</span><NumberField className="input" nullable value={w ?? null} onChange={v => set({ w: v, unit })} /></label>
      <span className="goal-ed-x">×</span>
      <label><span>{t('Reps')}</span><NumberField className="input" decimal={false} value={g.r ?? 1} onChange={v => set({ r: v })} /></label>
    </div>}
    {g.kind === 'reps' && <div className="goal-ed-row">
      <label><span>{t('Reps in one set')}</span><NumberField className="input" nullable decimal={false} value={g.r ?? null} onChange={v => set({ r: v })} /></label>
    </div>}
    {g.kind === 'hold' && <div className="goal-ed-row">
      <label><span>{t('Time (m:ss)')}</span><input className="input" inputMode="numeric" placeholder="3:00" value={hold} onChange={e => setHold(e.target.value)} /></label>
    </div>}
    {g.kind === 'cardio' && <div className="goal-ed-row">
      <label><span>{t('Distance (km)')}</span><NumberField className="input" nullable value={g.km ?? null} onChange={v => set({ km: v })} /></label>
      <span className="goal-ed-x">{t('in')}</span>
      <label><span>{t('Time (optional)')}</span><input className="input" inputMode="numeric" placeholder="25:00" value={time} onChange={e => setTime(e.target.value)} /></label>
    </div>}
    <p className="goal-ed-hint">{{
      lift: t('Reached the first time a working set hits this weight for at least these reps.'),
      reps: t('Reached the first time one working set has this many reps.'),
      hold: t('Reached the first time one timed set lasts this long.'),
      cardio: t('Reached the first time one session covers the distance, inside the time if you give one.'),
    }[g.kind]}</p>

    <div className="goal-ed-due">
      <span>{t('Aim to reach it by')}</span>
      {g.due
        ? <div className="goal-ed-due-on"><DatePicker value={g.due} min={todayISO()} onChange={due => set({ due })} label={t('Goal date')} />
          <button type="button" className="iconbtn sm" onClick={() => set({ due: '' })} aria-label={t('No date')}><Icon name="xmark" /></button></div>
        : <Button size="sm" icon="calendar" onClick={() => set({ due: plusWeeks(8) })}>{t('Add a date')}</Button>}
    </div>
    <input className="input goal-ed-note" maxLength={200} placeholder={t('Note (optional)')} value={g.note || ''} onChange={e => set({ note: e.target.value })} />

    <Button variant="primary" onClick={save} disabled={busy}>{goal ? t('Save goal') : t('Add goal')}</Button>
    {goal && onDelete && <><div style={{ height: 8 }} /><Button variant="danger" onClick={remove}>{t('Delete goal')}</Button></>}
  </div>
}

const plusWeeks = n => { const d = new Date(); d.setDate(d.getDate() + n * 7); return isoOf(d) }

export const goalSheet = props => useUI.getState().openSheet(close => <GoalSheet {...props} close={close} />)

