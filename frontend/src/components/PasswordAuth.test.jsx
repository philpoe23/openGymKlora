// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { passwordError, PasswordSignInSheet, ResetPasswordForm, PasswordRegisterForm, PasswordRow, PasswordSheet, EmailSheet, looksLikeEmail } from './PasswordAuth.jsx'
import { normalizeEmail } from '../../../api/password.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/* Password sign-in on screen (#118): the sign-in sheet and its reset-link half, creating a profile
   with a password and an e-mail, and the Settings rows that change the password and the sign-in
   e-mail behind the owner's proof. The API is a stand-in; what each form sends, and what it says
   back in the UI language, is the point. */
const mocks = vi.hoisted(() => {
  const state = { hasData: false, sheets: [], answers: {}, calls: [] }
  state.toast = vi.fn()
  state.setUser = vi.fn()
  state.adoptProfile = vi.fn(async () => ({}))
  state.pushState = vi.fn(async () => {})
  state.pullState = vi.fn(async () => {})
  state.passwordLogin = vi.fn()
  state.passwordRegister = vi.fn()
  state.passwordResetRedeem = vi.fn()
  state.passwordForgot = vi.fn(async () => ({ ok: true }))
  state.config = { password_login: true, password_mail: true }
  state.api = vi.fn(async (path, init) => {
    state.calls.push({ path, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null })
    const a = state.answers[(init?.method || 'GET') + ' ' + path]
    if (a instanceof Error) throw a
    return a ?? {}
  })
  state.snapshot = () => ({
    S: {}, config: state.config,
    setUser: state.setUser, adoptProfile: state.adoptProfile, pushState: state.pushState, pullState: state.pullState,
  })
  return state
})
vi.mock('../store/useStore.js', () => {
  const useStore = selector => selector ? selector(mocks.snapshot()) : mocks.snapshot()
  useStore.getState = mocks.snapshot
  return { useStore, hasData: () => mocks.hasData }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: (...a) => mocks.toast(...a), openSheet: (render, opts) => { mocks.sheets.push({ render, opts }); return {} } })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('../lib/api.js', () => ({
  api: (...a) => mocks.api(...a),
  passwordLogin: (...a) => mocks.passwordLogin(...a),
  passwordRegister: (...a) => mocks.passwordRegister(...a),
  passwordResetRedeem: (...a) => mocks.passwordResetRedeem(...a),
  passwordForgot: (...a) => mocks.passwordForgot(...a),
}))
vi.mock('../sheets.jsx', () => ({ askAddDeviceData: vi.fn() }))

const fail = (status, data) => Object.assign(new Error(data?.error || 'HTTP ' + status), { status, data })

const mounted = []
function mount(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(el))
  return host
}
const settle = () => act(() => new Promise(r => setTimeout(r, 0)))
function type(el, value) {
  act(() => {
    Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const byPlaceholder = (host, p) => host.querySelector(`input[placeholder="${p}"]`)
const button = (host, text) => [...host.querySelectorAll('button')].find(b => b.textContent === text)
const submit = async host => { act(() => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }); await settle() }
const alertText = host => host.querySelector('[role="alert"]')?.textContent || null
const click = async (host, text) => { act(() => button(host, text).click()); await settle() }

beforeEach(() => {
  mocks.config = { password_login: true, password_mail: true }
  mocks.hasData = false
  mocks.sheets.length = 0
  mocks.answers = {}
  mocks.calls.length = 0
  for (const f of [mocks.toast, mocks.setUser, mocks.adoptProfile, mocks.pushState, mocks.pullState, mocks.passwordLogin,
    mocks.passwordRegister, mocks.passwordResetRedeem]) f.mockClear()
})
afterEach(() => { act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) }) })

describe('passwordError', () => {
  it('words each server code in the UI language, and a pause with how long it lasts', () => {
    expect(passwordError(fail(401, { code: 'bad-credentials' }))).toBe('Wrong name, e-mail or password.')
    expect(passwordError(fail(400, { code: 'email-invalid' }))).toBe('That is not an e-mail address.')
    expect(passwordError(fail(409, { code: 'email-taken' }))).toBe('Another profile already uses this e-mail address.')
    expect(passwordError(fail(400, { code: 'too-common' }))).toMatch(/too easy to guess/)
    expect(passwordError(fail(400, { code: 'too-short' }))).toBe('Use at least 8 characters.')
    expect(passwordError(fail(409, { code: 'last-way-in' }))).toMatch(/only way into your profile/)
    // An account with no password has nothing to prove with; the reset gives it one.
    expect(passwordError(fail(403, { code: 'password-required' }))).toBe('Set a password first: use “Forgot your password?” on the sign-in page.')
    expect(passwordError(fail(400, { code: 'email-required' }))).toBe('An e-mail address is needed to sign in.')
    expect(passwordError(fail(429, { code: 'locked', retryAfter: 120 }))).toBe('Too many attempts. Try again in 2 minutes.')
    expect(passwordError(fail(429, { code: 'locked', retryAfter: 30 }))).toBe('Too many attempts. Try again in 30 seconds.')
    // No code: what the server said, as it said it.
    expect(passwordError(fail(500, { error: 'server error' }))).toBe('server error')
  })
})

describe('PasswordSignInSheet', () => {
  it('signs in with the name and password, then merges what this device kept', async () => {
    mocks.passwordLogin.mockResolvedValue({ id: 'u1', name: 'Ana' })
    const close = vi.fn()
    const host = mount(<PasswordSignInSheet close={close} />)
    const name = byPlaceholder(host, 'Name or e-mail')
    const pw = byPlaceholder(host, 'Password')
    // What password managers look for.
    expect(name.getAttribute('autocomplete')).toBe('username')
    expect(pw.getAttribute('autocomplete')).toBe('current-password')
    expect(pw.type).toBe('password')
    type(name, '  Ana '); type(pw, 'correct horse battery')
    await submit(host)
    expect(mocks.passwordLogin).toHaveBeenCalledWith('Ana', 'correct horse battery')
    expect(mocks.setUser).toHaveBeenCalledWith({ id: 'u1', name: 'Ana' }, { adopt: true })   // nothing syncs until the question is answered
    expect(close).toHaveBeenCalled()
    expect(mocks.adoptProfile).toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith('Welcome back, Ana')
  })

  it('a wrong password stays on the sheet and says so, without signing anyone in', async () => {
    mocks.passwordLogin.mockRejectedValue(fail(401, { error: 'wrong name or password', code: 'bad-credentials' }))
    const close = vi.fn()
    const host = mount(<PasswordSignInSheet close={close} />)
    type(byPlaceholder(host, 'Name or e-mail'), 'Ana'); type(byPlaceholder(host, 'Password'), 'nope nope nope')
    await submit(host)
    expect(alertText(host)).toBe('Wrong name, e-mail or password.')
    expect(mocks.setUser).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it('forgot password: asks for the e-mail and sends a link, with no reset code to type', async () => {
    const host = mount(<PasswordSignInSheet close={() => {}} />)
    act(() => button(host, 'Forgot your password?').click())
    expect(host.querySelector('h3').textContent).toBe('Forgot your password?')
    expect(byPlaceholder(host, 'Reset code')).toBeFalsy()
    type(byPlaceholder(host, 'E-mail address'), 'ana')
    await submit(host)
    expect(alertText(host)).toBe('Enter the e-mail address on your profile.')
    expect(mocks.passwordForgot).not.toHaveBeenCalled()
    type(byPlaceholder(host, 'E-mail address'), 'ana@example.com')
    await submit(host)
    expect(mocks.passwordForgot).toHaveBeenCalledWith('ana@example.com')
    expect(host.querySelector('h3').textContent).toBe('Check your e-mail')
  })

  it('forgot password without e-mail set up says to ask the owner', () => {
    mocks.config = { password_login: true }
    const host = mount(<PasswordSignInSheet close={() => {}} />)
    act(() => button(host, 'Forgot your password?').click())
    expect(host.textContent).toContain('Ask the owner to reset it')
    expect(host.querySelector('form')).toBeNull()
  })

  it('the one field takes an e-mail as well as a name, long enough for either, and sends it as typed', async () => {
    mocks.passwordLogin.mockResolvedValue({ id: 'u1', name: 'Ana' })
    const host = mount(<PasswordSignInSheet close={() => {}} />)
    expect(host.textContent).toContain('Use your profile name (or the e-mail you added to it) and your password.')
    const field = byPlaceholder(host, 'Name or e-mail')
    // Not type="email": that would refuse a plain name.
    expect(field.type).toBe('text')
    expect(field.getAttribute('autocomplete')).toBe('username')
    expect(+field.getAttribute('maxlength')).toBe(254)
    await submit(host)
    expect(alertText(host)).toBe('Enter your name or e-mail.')
    expect(mocks.passwordLogin).not.toHaveBeenCalled()
    type(field, ' Ana@Example.com '); type(byPlaceholder(host, 'Password'), 'correct horse battery')
    await submit(host)
    expect(mocks.passwordLogin).toHaveBeenCalledWith('Ana@Example.com', 'correct horse battery')
    expect(mocks.setUser).toHaveBeenCalledWith({ id: 'u1', name: 'Ana' }, { adopt: true })
  })

  it('the e-mailed link sets a new password: too short or mistyped is caught before any request', async () => {
    mocks.passwordResetRedeem.mockResolvedValue({ id: 'u1', name: 'Ana' })
    const done = vi.fn()
    const host = mount(<ResetPasswordForm email="ana@example.com" code="K7WQ-2MZP-4HXA" done={done} />)
    type(byPlaceholder(host, 'New password'), 'short')
    await submit(host)
    expect(alertText(host)).toBe('Use at least 8 characters.')
    type(byPlaceholder(host, 'New password'), 'a brand new passphrase')
    type(byPlaceholder(host, 'Repeat the password'), 'a brand new passphrse')
    await submit(host)
    expect(alertText(host)).toBe('The two passwords are not the same.')
    expect(mocks.passwordResetRedeem).not.toHaveBeenCalled()
    type(byPlaceholder(host, 'Repeat the password'), 'a brand new passphrase')
    await submit(host)
    expect(mocks.passwordResetRedeem).toHaveBeenCalledWith('ana@example.com', 'K7WQ-2MZP-4HXA', 'a brand new passphrase')
    expect(mocks.setUser).toHaveBeenCalled()
    expect(done).toHaveBeenCalled()
  })
})

describe('PasswordRegisterForm', () => {
  function Harness({ inviteOnly }) {
    const [name, setName] = React.useState('')
    const [code, setCode] = React.useState('')
    return <PasswordRegisterForm close={() => {}} inviteOnly={inviteOnly} name={name} setName={setName} code={code} setCode={setCode} />
  }
  it('checks the invite and the repeated password here, then creates the profile', async () => {
    mocks.passwordRegister.mockResolvedValue({ id: 'u9', name: 'Cleo' })
    const host = mount(<Harness inviteOnly />)
    type(byPlaceholder(host, 'Your name'), 'Cleo')
    type(byPlaceholder(host, 'E-mail address'), 'cleo@example.com')
    type(byPlaceholder(host, 'Password'), 'correct horse battery')
    type(byPlaceholder(host, 'Repeat the password'), 'correct horse battery')
    await submit(host)
    expect(alertText(host)).toBe('An invite code is required')
    type(byPlaceholder(host, 'Invite code'), 'abc123')
    type(byPlaceholder(host, 'Repeat the password'), 'correct horse batterY')
    await submit(host)
    expect(alertText(host)).toBe('The two passwords are not the same.')
    expect(mocks.passwordRegister).not.toHaveBeenCalled()
    type(byPlaceholder(host, 'Repeat the password'), 'correct horse battery')
    await submit(host)
    expect(mocks.passwordRegister).toHaveBeenCalledWith('Cleo', 'correct horse battery', 'ABC123', 'cleo@example.com')
    expect(mocks.setUser).toHaveBeenCalledWith({ id: 'u9', name: 'Cleo' })
    expect(mocks.pullState).toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith('Welcome, Cleo')
  })

  it('needs an e-mail, checks its shape here, and says when another profile has it', async () => {
    mocks.passwordRegister.mockResolvedValue({ id: 'u9', name: 'Cleo' })
    const host = mount(<Harness />)
    const mail = byPlaceholder(host, 'E-mail address')
    expect(mail.type).toBe('email')
    expect(mail.getAttribute('autocomplete')).toBe('email')
    type(byPlaceholder(host, 'Your name'), 'Cleo')
    type(byPlaceholder(host, 'Password'), 'correct horse battery')
    type(byPlaceholder(host, 'Repeat the password'), 'correct horse battery')
    await submit(host)
    expect(alertText(host)).toBe('That is not an e-mail address.')
    type(mail, 'cleo at example')
    type(byPlaceholder(host, 'Password'), 'correct horse battery')
    type(byPlaceholder(host, 'Repeat the password'), 'correct horse battery')
    await submit(host)
    expect(alertText(host)).toBe('That is not an e-mail address.')
    expect(mocks.passwordRegister).not.toHaveBeenCalled()
    mocks.passwordRegister.mockRejectedValueOnce(fail(409, { code: 'email-taken' }))
    type(mail, ' cleo@example.com ')
    await submit(host)
    expect(mocks.passwordRegister).toHaveBeenLastCalledWith('Cleo', 'correct horse battery', '', 'cleo@example.com')
    expect(alertText(host)).toBe('Another profile already uses this e-mail address.')
    await submit(host)
    expect(mocks.setUser).toHaveBeenCalledWith({ id: 'u9', name: 'Cleo' })
  })

  it('a name already taken by a password profile is said in words', async () => {
    mocks.passwordRegister.mockRejectedValue(fail(409, { code: 'name-taken' }))
    const host = mount(<Harness />)
    type(byPlaceholder(host, 'Your name'), 'Ana')
    type(byPlaceholder(host, 'E-mail address'), 'ana@example.com')
    type(byPlaceholder(host, 'Password'), 'correct horse battery')
    type(byPlaceholder(host, 'Repeat the password'), 'correct horse battery')
    await submit(host)
    expect(alertText(host)).toBe('Another profile already signs in with this name.')
  })
})

describe('Settings → Password', () => {
  const rowTitle = host => host.querySelector('.lrow-t')?.textContent
  const rowSub = host => host.querySelector('.lrow-s')?.textContent

  it('shows whether a password is set; without one it says how to get one, and opens nothing', async () => {
    mocks.answers['GET /api/account/password'] = { set: true, setAt: null, name: 'Ana', nameTaken: false }
    const host = mount(<PasswordRow />)
    await settle()
    expect(rowTitle(host)).toBe('Password')
    expect(rowSub(host)).toBe('Set · sign in as “Ana”')

    // Nothing here can prove a first password (the server takes only the current one), so the
    // reset link is the way.
    mocks.answers['GET /api/account/password'] = { set: false, setAt: null, name: 'Ana', nameTaken: false }
    const none = mount(<PasswordRow />)
    await settle()
    expect(rowSub(none)).toBe('Set a password first: use “Forgot your password?” on the sign-in page.')
    act(() => none.querySelector('.lrow').click())
    expect(mocks.sheets).toHaveLength(0)
  })

  it('the sign-in e-mail sits right under the password, with the address when there is one', async () => {
    const titles = host => [...host.querySelectorAll('.lrow-t')].map(e => e.textContent)
    const subs = host => [...host.querySelectorAll('.lrow-s')].map(e => e.textContent)
    mocks.answers['GET /api/account/password'] = { set: true, setAt: null, name: 'Ana', nameTaken: false, email: 'ana@example.com' }
    const host = mount(<PasswordRow />)
    await settle()
    expect(titles(host)).toEqual(['Password', 'Sign-in e-mail'])
    expect(subs(host)[1]).toBe('Sign in with “ana@example.com” instead of your name')
    mocks.answers['GET /api/account/password'] = { set: true, setAt: null, name: 'Ana', nameTaken: false, email: null }
    const unset = mount(<PasswordRow />)
    await settle()
    expect(subs(unset)[1]).toBe('Not set. Lets you sign in with an e-mail instead of your name.')
    act(() => [...unset.querySelectorAll('.lrow')].find(r => r.textContent.includes('Sign-in e-mail')).click())
    const sheet = mount(mocks.sheets.at(-1).render(() => {}))
    expect(sheet.querySelector('h3').textContent).toBe('Add a sign-in e-mail')
  })

  // The server signs in by an address only for a profile with a password (emailHolder in
  // api/server.js), so a profile without one, or one whose name is blocked, is not offered one;
  // an address saved while a password existed stays reachable, and says it is asleep.
  it('the sign-in e-mail row needs a password, and a saved address without one says it does not sign in', async () => {
    const titles = host => [...host.querySelectorAll('.lrow-t')].map(e => e.textContent)
    const subs = host => [...host.querySelectorAll('.lrow-s')].map(e => e.textContent)
    mocks.answers['GET /api/account/password'] = { set: false, setAt: null, name: 'Ana', nameTaken: false, email: null }
    const noPassword = mount(<PasswordRow />)
    await settle()
    expect(titles(noPassword)).toEqual(['Password'])
    mocks.answers['GET /api/account/password'] = { set: false, setAt: null, name: 'Ana', nameTaken: true, email: null }
    const blocked = mount(<PasswordRow />)
    await settle()
    expect(titles(blocked)).toEqual(['Password'])
    mocks.answers['GET /api/account/password'] = { set: false, setAt: null, name: 'Ana', nameTaken: false, email: 'ana@example.com' }
    const kept = mount(<PasswordRow />)
    await settle()
    expect(titles(kept)).toEqual(['Password', 'Sign-in e-mail'])
    expect(subs(kept)[1]).toBe('“ana@example.com” is saved, but signs in only once this profile has a password.')
  })

  it('a change sends the current password; a wrong one is said on the sheet', async () => {
    mocks.answers['POST /api/account/password'] = fail(403, { code: 'current-wrong' })
    const close = vi.fn()
    const host = mount(<PasswordSheet status={{ set: true, name: 'Ana' }} close={close} done={() => {}} />)
    type(byPlaceholder(host, 'Current password'), 'old passphrase here')
    type(byPlaceholder(host, 'New password'), 'a brand new passphrase')
    type(byPlaceholder(host, 'Repeat the password'), 'a brand new passphrase')
    await submit(host)
    expect(mocks.calls.at(-1).body).toEqual({ next: 'a brand new passphrase', current: 'old passphrase here' })
    expect(alertText(host)).toBe('Your current password is not right.')
    expect(close).not.toHaveBeenCalled()
    // Removing is not offered on the web: the server allows it only for a Google-linked profile,
    // and the status does not say whether this is one.
    expect(button(host, 'Remove password')).toBeUndefined()
  })
})

/* Settings → Sign-in e-mail: the address first, checked here, then the owner's proof (proveOwner in
   api/server.js), the password, which carries the save. Nothing is sent before the proof. An
   address can be changed but never removed. */
describe('Settings → Sign-in e-mail', () => {
  const posts = () => mocks.calls.filter(c => c.path === '/api/account/email')
  function open(status = { set: true, name: 'Ana', email: null }) {
    const close = vi.fn(), done = vi.fn()
    return { host: mount(<EmailSheet status={status} close={close} done={done} />), close, done }
  }

  it('checks the address before asking for proof, then saves it with the password as proof', async () => {
    mocks.answers['POST /api/account/email'] = { ok: true, email: 'ana@example.com' }
    const { host, close, done } = open()
    const input = byPlaceholder(host, 'E-mail address')
    expect(input.type).toBe('email')
    expect(input.getAttribute('autocomplete')).toBe('email')
    expect(host.textContent).toContain('a reset link can be sent to it')
    type(input, 'not an address')
    await submit(host)
    expect(alertText(host)).toBe('That is not an e-mail address.')
    expect(byPlaceholder(host, 'Current password')).toBeNull()
    type(byPlaceholder(host, 'E-mail address'), ' ana@example.com ')
    await submit(host)
    // The proof step: nothing sent yet.
    expect(host.textContent).toContain('ana@example.com')
    expect(host.textContent).toContain('First confirm that it is you.')
    expect(posts()).toEqual([])
    type(byPlaceholder(host, 'Current password'), 'correct horse battery')
    await click(host, 'Save')
    expect(posts()).toEqual([{ path: '/api/account/email', method: 'POST', body: { email: 'ana@example.com', current: 'correct horse battery' } }])
    expect(close).toHaveBeenCalled()
    expect(done).toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith('E-mail saved')
  })

  it('an address another profile uses is said on the proof step', async () => {
    mocks.answers['POST /api/account/email'] = fail(409, { code: 'email-taken' })
    const { host, close } = open()
    type(byPlaceholder(host, 'E-mail address'), 'ana@example.com')
    await submit(host)
    type(byPlaceholder(host, 'Current password'), 'correct horse battery')
    await click(host, 'Save')
    expect(posts()).toEqual([{ path: '/api/account/email', method: 'POST', body: { email: 'ana@example.com', current: 'correct horse battery' } }])
    expect(alertText(host)).toBe('Another profile already uses this e-mail address.')
    expect(close).not.toHaveBeenCalled()
    await click(host, 'Back')
    expect(byPlaceholder(host, 'E-mail address').value).toBe('ana@example.com')
  })

  it('a profile with no password is told how to get one at the proof step, and nothing is sent', async () => {
    const { host } = open({ set: false, name: 'Ana', email: 'ana@example.com' })
    type(byPlaceholder(host, 'E-mail address'), 'new@example.com')
    await submit(host)
    expect(byPlaceholder(host, 'Current password')).toBeNull()
    expect(host.textContent).toContain('Set a password first: use “Forgot your password?” on the sign-in page.')
    expect(button(host, 'Save')).toBeUndefined()
    expect(posts()).toEqual([])
  })

  it('changing to the address it already has is caught here', async () => {
    const { host } = open({ set: true, name: 'Ana', email: 'ana@example.com' })
    expect(host.querySelector('h3').textContent).toBe('Change sign-in e-mail')
    expect(byPlaceholder(host, 'E-mail address').value).toBe('ana@example.com')
    type(byPlaceholder(host, 'E-mail address'), 'ANA@example.com')
    await submit(host)
    expect(alertText(host)).toBe('That is already your sign-in e-mail.')
  })

  it('the address it already has is recognised the way the server folds it (NFKC), not only by case', async () => {
    const { host } = open({ set: true, name: 'Ana', email: 'ana@example.com' })
    type(byPlaceholder(host, 'E-mail address'), '\uFF21na@example.com')   // a full-width "A"
    await submit(host)
    expect(alertText(host)).toBe('That is already your sign-in e-mail.')
    expect(posts()).toEqual([])
  })

  it('looks at an address the way the server does, so nothing it accepts is refused here or the other way round', () => {
    const cases = ['ana@example.com', ' Ana@Example.COM ', '\uFF21na@example.com', 'a.b+c@sub.example.co', 'ana@example.c', 'ana@example',
      'ana@@example.com', 'a b@example.com', 'ana@.example.com', 'ana@-example.com', 'ana@example..com', 'a..b@example.com',
      '"ana"@example.com', 'ana@exa,mple.com', 'ana@example.c0m', 'x'.repeat(65) + '@example.com', 'a@' + 'b'.repeat(250) + '.com',
      'ana@exämple.de', 'ana@example.com.', '', '@example.com', 'ana@']
    for (const c of cases) expect(looksLikeEmail(c), JSON.stringify(c)).toBe(normalizeEmail(c) !== null)
  })

  it('has no remove button: an address can be changed, never removed', () => {
    expect(button(open().host, 'Remove e-mail')).toBeUndefined()
    expect(button(open({ set: true, name: 'Ana', email: 'ana@example.com' }).host, 'Remove e-mail')).toBeUndefined()
  })
})
