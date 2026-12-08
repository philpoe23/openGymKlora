import Icon from '../components/Icon.jsx'

// Klora Fitness: one client's onboarding, as the trainer reads it. The onboarding forms are her
// own forms now (api/forms.js, form-templates.js), so their answers show with the rest of the
// client's forms; what is here is the screening read-out worked out from them (api/screening.js,
// `ScreeningReadout`), and, for a client who joined before that, the old fixed forms as they sent
// them (api/intake.js, `Intake`).

const STAGE1 = [
  'Heart condition or stroke',
  'Unexplained chest pain or discomfort',
  'Faint, dizzy or loses balance during exercise',
  'Asthma attack needing immediate medical attention (last 12 months)',
  'Trouble controlling blood sugar (last 3 months)',
  'Other condition needing special consideration'
]
const SEX = { female: 'Female', male: 'Male', other: 'Other / N/A' }
const LENGTH = { '<30': 'under 30 min', '30-45': '30–45 min', '45-60': '45–60 min', '>60': 'over 60 min' }
const DAY = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }

const fmtDay = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : ''
const has = v => v !== null && v !== undefined && v !== ''

function Line({ q, a }) {
  if (!has(a)) return null
  return <div className="tr-intake-line"><div className="small muted">{q}</div><div className="tr-intake-a">{a}</div></div>
}

function YesNo({ q, v, children }) {
  if (!v || v.yes === null || v.yes === undefined) return null
  return <div className="tr-intake-line">
    <div className="small muted">{q}</div>
    <div className="tr-intake-a">{v.yes ? <b>Yes</b> : 'No'}{v.yes && v.details ? ': ' + v.details : ''}</div>
    {v.yes && children}
  </div>
}

const meds = m => m?.yes ? 'On medication' + (m.details ? ': ' + m.details : '') : m?.yes === false ? 'No medication' : ''

const fmtSent = at => new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })

/** The APSS read-out from a client's answers to the screening questions in the trainer's forms. */
export function ScreeningReadout({ s }) {
  return <div className="card">
    <div className="row between"><h2 style={{ margin: 0 }}>Screening read-out</h2>
      {s.at ? <span className="small muted">From answers sent {fmtSent(s.at)}</span> : null}</div>
    {s.seekGuidance
      ? <div className="tr-intake-flag rk-peach"><Icon name="warning" /><div><b>Medical clearance first.</b> They answered yes to: {s.clearance.join('; ')}.</div></div>
      : <div className="tr-intake-flag rk-mint"><Icon name="checkCircle" /><div><b>Stage 1 clear.</b> No to every question that needs medical clearance.</div></div>}
    {(has(s.minutes) || has(s.age) || has(s.bmi)) && <p className="tr-sentence">
      {has(s.minutes) ? <><b>{s.minutes}</b> weighted minutes a week: {s.activity === 'continue' ? 'continue at current levels.' : 'light to moderate, building slowly.'}</> : null}
      {has(s.age) ? <> Age <b>{s.age}</b>.</> : null}{has(s.bmi) ? <> BMI <b>{s.bmi}</b>.</> : null}</p>}
    {s.risks?.length ? <>
      <h3 style={{ margin: '12px 0 6px' }}>Stage 2 risk factors</h3>
      <div className="tr-intake-risks">{s.risks.map(r => <span key={r.key} className="kl-badge rk rk-butter">{r.text}</span>)}</div>
    </> : <p className="small muted" style={{ marginBottom: 0 }}>No stage 2 risk factors from what they filled in.</p>}
  </div>
}

/** A client's onboarding: the read-out, and the old fixed forms if they sent those. */
export function Onboarding({ rec, name }) {
  const none = !rec.screening && !rec.intake && !rec.forms?.length
  if (none) return <div className="tr-empty">
    <h3>No forms sent yet</h3>
    <p style={{ margin: '0 auto' }}>{name || 'They'} fill in your sign-up forms (the consultation, the health check and the agreement) when they first sign in to the app. Their answers land here.</p>
  </div>
  return <>
    {rec.screening && <ScreeningReadout s={rec.screening} />}
    {rec.intake && <>
      {rec.screening && <h4 className="sec">Their first onboarding forms</h4>}
      <Intake intake={rec.intake} name={name} />
    </>}
  </>
}

export default function Intake({ intake, name }) {
  if (!intake) return null
  const a = intake.answers || {}, s = intake.assessment || {}
  const ab = a.about || {}, em = a.emergency || {}, h = a.health || {}, g = a.goals || {}, t = a.training || {}, act = a.activity || {}
  const dose = k => { const d = act[k] || {}; return has(d.sessions) || has(d.minutes) ? `${d.sessions ?? '–'} sessions, ${d.minutes ?? '–'} min` : '' }
  return <>
    <div className="card">
      <div className="row between"><h2 style={{ margin: 0 }}>Screening read-out</h2>
        <span className="small muted">Sent {new Date(intake.at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}</span></div>
      {s.seekGuidance
        ? <div className="tr-intake-flag rk-peach"><Icon name="warning" /><div><b>Stage 1: medical clearance first.</b> They answered yes to: {s.stage1Yes.map(n => STAGE1[n - 1]).join('; ')}.
          {a.stage1Details ? <div style={{ marginTop: 6 }}>“{a.stage1Details}”</div> : null}</div></div>
        : <div className="tr-intake-flag rk-mint"><Icon name="checkCircle" /><div><b>Stage 1 clear.</b> No to all six questions.</div></div>}
      <p className="tr-sentence"><b>{s.minutes ?? 0}</b> weighted minutes a week: {s.activity === 'continue' ? 'continue at current levels.' : 'light to moderate, building slowly.'}
        {has(s.age) ? <> Age <b>{s.age}</b>.</> : null}{has(s.bmi) ? <> BMI <b>{s.bmi}</b>.</> : null}</p>
      {s.risks?.length ? <>
        <h3 style={{ margin: '12px 0 6px' }}>Stage 2 risk factors</h3>
        <div className="tr-intake-risks">{s.risks.map(r => <span key={r.key} className="kl-badge rk rk-butter">{r.text}</span>)}</div>
      </> : <p className="small muted" style={{ marginBottom: 0 }}>No stage 2 risk factors from what they filled in.</p>}
    </div>

    <div className="card">
      <h2>Client</h2>
      <Line q="Name" a={ab.name} />
      <Line q="Date of birth" a={[fmtDay(ab.dob), SEX[ab.sex]].filter(Boolean).join(' · ')} />
      <Line q="E-mail" a={ab.email} />
      <Line q="Phone" a={ab.phone} />
      <Line q="Emergency contact" a={[em.name, em.relationship, em.phone].filter(Boolean).join(' · ')} />
    </div>

    <div className="card">
      <h2>Goals</h2>
      <Line q="What they’d change or improve" a={g.improve} />
      <Line q="Where" a={g.where} />
      <Line q="Why" a={g.why} />
      <Line q="By when" a={g.when} />
      <Line q="Feel now → want to feel → if they miss" a={[g.feelNow, g.feelWant, g.feelMissed].some(has) ? [g.feelNow || '–', g.feelWant || '–', g.feelMissed || '–'].join('  →  ') : ''} />
      <Line q="Habits that led here" a={g.habits} />
      <Line q="What needs to change" a={g.change} />
      <Line q="Needs most help with" a={g.help} />
    </div>

    <div className="card">
      <h2>Training</h2>
      <Line q="Days a week" a={t.daysPerWeek} />
      <Line q="Days" a={(t.days || []).map(d => DAY[d]).join(', ')} />
      <Line q="Times" a={t.times} />
      <Line q="Session length" a={LENGTH[t.length]} />
      <Line q="Favourite exercises" a={t.favourite} />
      <Line q="Least favourite" a={t.leastFavourite} />
      <Line q="Thinking about starting / what stopped them" a={t.thinking} />
      <Line q="Past trainer or program" a={t.pastCoach} />
      <Line q="Ideal session or program" a={t.ideal} />
      <Line q="Anything else" a={t.other} />
    </div>

    <div className="card">
      <h2>Health (stage 2)</h2>
      <Line q="Light / moderate / vigorous a week" a={['light', 'moderate', 'vigorous'].some(k => dose(k)) ? ['light', 'moderate', 'vigorous'].map(k => dose(k) || '–').join('  ·  ') : ''} />
      <Line q="Weight · height · waist" a={[h.weightKg && h.weightKg + ' kg', h.heightCm && h.heightCm + ' cm', h.waistCm && 'waist ' + h.waistCm + ' cm'].filter(Boolean).join(' · ')} />
      <Line q="Family history of heart disease" a={(h.family || []).map(f => `${f.relationship || 'relative'}${has(f.age) ? ' at ' + f.age : ''}`).join(', ')} />
      <YesNo q="Smokes, or quit in the last 6 months" v={h.smoking} />
      <YesNo q="High blood pressure" v={h.bp}>
        <div className="small">{[has(h.bp?.systolic) && `${h.bp.systolic}/${h.bp.diastolic ?? '–'} mmHg`, meds(h.bp?.meds)].filter(Boolean).join(' · ')}</div>
      </YesNo>
      <YesNo q="High cholesterol / blood lipids" v={h.cholesterol}>
        <div className="small">{[
          has(h.cholesterol?.total) && 'total ' + h.cholesterol.total, has(h.cholesterol?.hdl) && 'HDL ' + h.cholesterol.hdl,
          has(h.cholesterol?.ldl) && 'LDL ' + h.cholesterol.ldl, has(h.cholesterol?.triglycerides) && 'TG ' + h.cholesterol.triglycerides,
          meds(h.cholesterol?.meds)
        ].filter(Boolean).join(' · ')}</div>
      </YesNo>
      <YesNo q="High blood sugar" v={h.glucose}>
        <div className="small">{[has(h.glucose?.fasting) && 'fasting ' + h.glucose.fasting + ' mmol/L', meds(h.glucose?.meds)].filter(Boolean).join(' · ')}</div>
      </YesNo>
      <YesNo q="Other prescribed medication" v={h.medication} />
      <YesNo q="In hospital in the last 12 months" v={h.hospital} />
      <YesNo q="Pregnant, or gave birth in the last 12 months" v={h.pregnancy} />
      <YesNo q="Muscle, bone or joint problem exercise could worsen" v={h.musculoskeletal} />
    </div>

    <div className="card">
      <h2>Agreement</h2>
      <p className="tr-sentence" style={{ marginTop: 0 }}>Signed <b style={{ fontStyle: 'italic' }}>{a.consent?.signature}</b> on {new Date(intake.at).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}: accepted the participation agreement, confirmed they are 18 or older and that their answers are correct.</p>
    </div>
  </>
}
