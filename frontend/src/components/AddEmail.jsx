// Klora: e-mail is how everyone signs in (docs/superpowers/specs/2026-12-14-pocketbase-auth-design.md,
// section 3). An account made before that has none (the user object says `needsEmail`); it is
// asked for right after sign-in, and the app cannot be used until it is given. The proof is the
// account's password, or nothing at all for an account that has no password either: the server
// takes that first address on the session alone (POST /api/account/email).
import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { passwordError, looksLikeEmail, notReached } from './PasswordAuth.jsx'
import { leaveServer } from './ServerSync.jsx'
import { confirmSheet } from '../sheets.jsx'
import { Button } from './ui.jsx'

const field = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false }
const errStyle = { color: 'var(--red)', marginTop: 10 }

export function AddEmailSheet({ user, hasPassword, done }) {
  const [email, setEmail] = useState('')
  const [current, setCurrent] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const save = async ev => {
    ev.preventDefault()
    if (busy) return
    const clean = email.trim()
    const bad = !looksLikeEmail(clean) ? t('That is not an e-mail address.')
      : hasPassword && !current ? t('Enter your password.')
      : null
    if (bad) { setErr(bad); return }
    setBusy(true); setErr(null)
    try {
      await api('/api/account/email', { method: 'POST', body: JSON.stringify({ email: clean, ...(hasPassword ? { current } : {}) }) })
      await done()
    } catch (e) { setErr(passwordError(e)) }
    finally { setBusy(false) }
  }
  return <>
    <h3>{t('Add your e-mail')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>{t('Hi {0}. Klora now uses your e-mail address to sign you in. Add it once and you are done.', user?.name || '')}</div>
    <form onSubmit={save} noValidate>
      <input className="input" type="email" name="email" autoComplete="email" inputMode="email" placeholder={t('E-mail address')} maxLength={254}
        value={email} onChange={e => setEmail(e.target.value)} {...field} />
      {hasPassword && <>
        <div style={{ height: 10 }} />
        {/* Tells a password manager which account the password belongs to. */}
        <input type="text" name="username" autoComplete="username" value={user?.name || ''} readOnly hidden />
        <input className="input" type="password" name="current-password" autoComplete="current-password" placeholder={t('Your password')}
          value={current} onChange={e => setCurrent(e.target.value)} />
      </>}
      {err && <div className="small" role="alert" style={errStyle}>{err}</div>}
      <div style={{ height: 12 }} />
      <Button type="submit" variant="primary" disabled={busy}>{t('Save')}</Button>
    </form>
  </>
}

// The way out of the gate: someone who forgot the password of an account with no e-mail cannot
// use "Forgot your password?" (it needs the address), and an admin's reset code is redeemed on the
// sign-in screen. The same sign-out as Settings → Sign out: asked first, and it never drops a
// change the server has not seen without saying so (leaveServer).
const toast = m => useUI.getState().toast(m)
function exportBackup() {
  const json = JSON.stringify(useStore.getState().S, null, 2)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  a.download = 'opengym-backup-' + new Date().toISOString().slice(0, 10) + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
  toast(t('Backup exported'))
}
export const signOutFromGate = () => confirmSheet({
  title: t('Sign out?'),
  message: t('Your data is removed from this browser; your profile on the server keeps it. First it checks that the server has every change. If not, you choose what happens to them.'),
  confirmText: t('Sign out'), danger: true,
  onConfirm: () => leaveServer('signout', { exportBackup, done: r => { if (r?.stashed) toast(t('The changes your server has not seen are kept on this device, and added back when it connects as this account again.')) } }),
})

// What App.jsx shows instead of the app while the signed-in user has no e-mail. It asks once
// whether the account has a password (GET /api/account/password → `set`), and once the address
// is saved reads the user back from the server, which clears `needsEmail` and lets the app in.
// A session the server no longer knows (401) is a signed-out browser: back to the sign-in screen.
export function AddEmailGate() {
  const user = useStore(s => s.user)
  const [hasPassword, setHasPassword] = useState(null)   // null until the server has said
  const [err, setErr] = useState(null)
  const load = () => {
    setErr(null)
    api('/api/account/password').then(r => setHasPassword(!!r?.set)).catch(e => {
      if (e?.status === 401) { useStore.getState().setUser(null); return }
      setErr(notReached(e) ? t('Could not reach the server.') : passwordError(e))
    })
  }
  useEffect(() => { load() }, [])
  const done = async () => {
    const me = await api('/api/me')
    if (me?.user) useStore.getState().setUser(me.user)
  }
  return <div className="kl-login">
    <div className="kl-panel">
      {hasPassword != null ? <AddEmailSheet user={user} hasPassword={hasPassword} done={done} />
        : err ? <>
          <div className="small" role="alert" style={errStyle}>{err}</div>
          <div style={{ height: 12 }} />
          <Button type="button" variant="primary" onClick={load}>{t('Try again')}</Button>
        </> : null}
      <div style={{ height: 8 }} />
      <Button type="button" variant="ghost" className="dim" onClick={signOutFromGate}>{t('Sign out')}</Button>
    </div>
  </div>
}
