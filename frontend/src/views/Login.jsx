import { useStore } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { DEMO, REPO } from '../lib/demo.js'
import { guestAllowed } from '../lib/guest.js'
import { useState, useEffect } from 'react'
import { Button, Segmented } from '../components/ui.jsx'
import { passwordOn, PasswordRegisterForm, PasswordSignInSheet, ResetPasswordForm } from '../components/PasswordAuth.jsx'
import logoUrl from '../assets/klora-logo.png'

function RegisterSheet({ close }) {
  const { loadConfig } = useStore()
  const config = useStore(s => s.config)
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const inviteOnly = !!config?.invite_only
  // Klora: STAFF_ONLY_WEB (GET /api/config `staff_only`). A web profile is a staff profile, and
  // once there is any profile it takes a staff invite code; the very first one does not.
  const staff = !!config?.staff_only
  // Boot already fetched this; retry here only if that attempt failed, so the invite field still
  // appears on an instance whose config arrived late rather than never.
  useEffect(() => { loadConfig() }, [loadConfig])
  return <>
    <h3>{staff ? t('Create a staff profile') : t('Create your profile')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>{t('Pick a name, your e-mail and a password. You sign in with your e-mail.')}</div>
    {staff && !inviteOnly && <div className="muted small" style={{ marginBottom: 14 }}>{t('This is the first profile here, so it needs no invite code and becomes the owner.')}</div>}
    <PasswordRegisterForm close={close} inviteOnly={inviteOnly} name={name} setName={setName} code={code} setCode={setCode} />
  </>
}

// The brand mark: Klora's own logo, the cream wordmark on its pink pebble (assets/).
export function KloraMark() {
  return <div className="kl-mark"><img src={logoUrl} alt="Klora" width="180" height="81" /></div>
}

function Intro({ staff }) {
  return <div>
    <KloraMark />
    {staff ? <>
      <h1 className="kl-hero"><em>Klora</em> {t('staff sign-in')}</h1>
    </> : <>
      <h1 className="kl-hero">{t('Train with')} <em>Klora.</em></h1>
      <p className="kl-lede">{t('Your sessions, your progress and your coach, in one place.')}</p>
    </>}
    <div className="kl-weights" aria-hidden="true">
      <span className="rk rk-rose" /><span className="rk rk-lilac" /><span className="rk rk-mint" /><span className="rk rk-butter" />
    </div>
  </div>
}

// The e-mailed reset link lands here signed out: #/reset?e=<e-mail>&c=<code>.
const readResetLink = () => {
  const m = /^#\/reset\?(.*)$/.exec(typeof location === 'undefined' ? '' : location.hash)
  if (!m) return null
  const q = new URLSearchParams(m[1])
  return q.get('e') && q.get('c') ? { email: q.get('e'), code: q.get('c') } : null
}

export default function Login() {
  const { setGuest } = useStore()
  const [resetLink, setResetLink] = useState(readResetLink)
  const leaveReset = () => { setResetLink(null); history.replaceState(null, '', location.pathname + location.search + '#/home') }
  const config = useStore(s => s.config)
  // Klora: on a staff-only web sign-in there is no local, account-less way in either.
  const staff = !!config?.staff_only
  const canGuest = guestAllowed(config) && !staff
  const pwOn = passwordOn(config)
  const canJoin = pwOn
  const [mode, setMode] = useState('in')

  // Demo build: no backend to sign in against — the only way in is the local guest profile.
  if (DEMO) return (
    <div className="kl-login">
      <Intro />
      <div className="kl-panel">
        <div className="muted" style={{ marginBottom: 16 }}>{t('Live demo. Everything stays in this browser.')}</div>
        <Button variant="primary" icon="play" onClick={() => setGuest(true)}>{t('Start the demo')}</Button>
        <div className="small muted" style={{ marginTop: 14, lineHeight: 1.45 }}>
          {t('This demo runs entirely in your browser on example data. Nothing is sent anywhere.')}
        </div>
        <div className="kl-foot"><a href={REPO} target="_blank" rel="noopener">{t('Self-host it in a minute →')}</a></div>
      </div>
    </div>
  )

  // Klora staff: the web is a staff sign-in and nothing else, so just the username and password
  // fields on the page itself. No new profile once one exists. Everyone else gets the same form,
  // worded for a client.
  const signInPanel = resetLink && pwOn ? <ResetPasswordForm email={resetLink.email} code={resetLink.code} done={leaveReset} />
    : pwOn ? <PasswordSignInSheet staff={staff} close={() => {}} />
    // Without passwords and without the guest entrance there is no way in from this browser,
    // so say that plainly instead of offering a local profile that cannot be created.
    : <div className="small muted" style={{ lineHeight: 1.45 }}>{canGuest
    ? t('You can still use Klora locally on this device.')
    : t('This server does not take sign-ins from this browser.')}</div>

  return (
    <div className="kl-login">
      <Intro staff={staff} />
      <div>
        <div className="kl-panel">
          {/* Staff profiles are made from an invite (Admin → Invites), not from here; only the very
              first profile on an empty instance, the owner's, is created on this page. */}
          {canJoin && (!staff || !config?.invite_only) && <Segmented options={[{ value: 'in', label: t('Sign in') }, { value: 'join', label: staff ? t('New staff profile') : t('Create new profile') }]} value={mode} onChange={setMode} />}
          {mode === 'join' && canJoin && (!staff || !config?.invite_only) ? <RegisterSheet close={() => setMode('in')} /> : signInPanel}
          {canGuest && <><div className="kl-or">{t('or')}</div>
            <Button variant="ghost" onClick={() => setGuest(true)}>{t('Continue without account')}</Button></>}
        </div>
      </div>
    </div>
  )
}
