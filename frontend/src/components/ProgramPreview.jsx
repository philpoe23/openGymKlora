import { EXIDX } from '../lib/exercises.js'
import { exerciseNameFor, t } from '../lib/i18n.js'
import { exLine } from '../lib/history.js'
import { supersetColors } from '../lib/superset-colors.js'
import Icon from './Icon.jsx'

// Klora: what is in a program, day by day, before it is added — each superset in its own rack
// colour with its letter, as the editors show it. `bundle` is a parsed plan (lib/plan-share.js
// parsePlan), so its numbers are already in `unit`.
export default function ProgramPreview({ bundle, unit }) {
  const custom = Object.fromEntries((bundle?.customEx || []).map(c => [c.id, c]))
  const nameOf = id => EXIDX[id] ? exerciseNameFor(EXIDX[id]) : (custom[id]?.n || t('Unknown exercise'))
  return <div className="pp">
    {(bundle?.routines || []).map((r, ri) => {
      const ss = supersetColors(r.ex)
      return <div key={r.id || ri} className="pp-day">
        <div className="pp-day-t">{r.name}</div>
        {r.ex.map((e, i) => {
          const g = ss.at(i)
          return <div key={i} className={'pp-ex' + (g ? ' ssg' : '')} data-ss={g?.tier}>
            {g && <span className="ss-tag" title={t('Superset')}>{g.pos === 1 && <Icon name="link" />}{g.letter}{g.pos}</span>}
            <span className="grow">{nameOf(e.id)}</span>
            <span className="small dim" style={{ whiteSpace: 'nowrap' }}>{exLine(e, unit)}</span>
          </div>
        })}
      </div>
    })}
  </div>
}
