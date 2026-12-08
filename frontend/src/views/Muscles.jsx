import { useNavigate } from 'react-router-dom'
import { t } from '../lib/i18n.js'
import MuscleExplorer from '../components/MuscleExplorer.jsx'
import { exerciseDetailSheet, addToRoutineSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { BackButton } from '../components/ui.jsx'

export default function Muscles() {
  const nav = useNavigate()
  return <>
    <BackButton label={t('Exercises')} onClick={() => nav('/library')} />
    <div className="hdr">
      <div style={{ flex: 1 }}><h1>{t('Explore muscles')}</h1><div className="sub">{t('Choose a muscle to see exercises that train it.')}</div></div></div>

    <MuscleExplorer onDetail={exerciseDetailSheet} onPlan={addToRoutineSheet} />
  </>
}
