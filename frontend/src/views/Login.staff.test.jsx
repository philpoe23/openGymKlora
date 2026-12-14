// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Login from './Login.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/* Klora: with STAFF_ONLY_WEB the browser sign-in is for staff (GET /api/config `staff_only`).
   No way in without an account, sign-up asks for a staff invite once a profile exists, and a
   client turned away is told to use the app. Without the flag nothing changes. */
const mocks = vi.hoisted(() => {
  const state = { webauthn: true, config: null, sheets: [] }
  state.snapshot = () => ({
    config: state.config, S: {},
    setUser: vi.fn(), adoptProfile: vi.fn(), setGuest: vi.fn(), loadConfig: vi.fn(async () => state.config),
    pushState: vi.fn(), pullState: vi.fn(),
  })
  return state
})
vi.mock('../store/useStore.js', () => {
  const useStore = selector => selector ? selector(mocks.snapshot()) : mocks.snapshot()
  useStore.getState = mocks.snapshot
  return { useStore, hasData: () => false }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: vi.fn(), openSheet: render => { mocks.sheets.push(render); return {} } })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('../lib/api.js', () => ({
  webauthnOK: () => mocks.webauthn, passkeyLogin: vi.fn(), passkeyError: (e, f) => e?.data?.code === 'staff-only' ? 'staff' : f, passkeyRegister: vi.fn(), BIO: 'your fingerprint', bio: () => 'your fingerprint',
  api: vi.fn(), passkeyAssertion: vi.fn(), passwordLogin: vi.fn(), passwordRegister: vi.fn(), passwordResetRedeem: vi.fn(),
}))
vi.mock('../lib/demo.js', () => ({ DEMO: false, REPO: 'https://example.invalid' }))
vi.mock('../sheets.jsx', () => ({ askAddDeviceData: vi.fn(), confirmSheet: vi.fn() }))

const mounted = []
function mount(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(el))
  return host
}
const buttons = host => [...host.querySelectorAll('button')].map(b => b.textContent)
const button = (host, text) => [...host.querySelectorAll('button')].find(b => b.textContent === text)

beforeEach(() => { mocks.webauthn = true; mocks.config = null; mocks.sheets.length = 0 })
afterEach(() => { act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) }) })

describe('Login on a staff-only web sign-in', () => {
  it('without the flag it offers the guest way in as before', () => {
    mocks.config = { invite_only: false }
    const page = mount(<Login />)
    expect(buttons(page)).toContain('Continue without account')
    expect(page.textContent).not.toContain('staff')
  })
  it('says it is the staff sign-in and has no way in without an account', () => {
    mocks.config = { staff_only: true, invite_only: true, allow_guest: true }
    const page = mount(<Login />)
    expect(page.textContent).toContain('staff sign-in')
    expect(page.textContent).not.toContain('Klora app')
    expect(buttons(page)).not.toContain('Continue without account')
  })
  it('shows just the username and password, with no passkey, device code or sign-up', () => {
    mocks.config = { staff_only: true, invite_only: true, password_login: true }
    const page = mount(<Login />)
    expect(buttons(page)).not.toContain('New staff profile')
    const form = page.querySelector('form')
    expect(form.querySelector('input[name="username"]')).toBeTruthy()
    expect(form.querySelector('input[type="password"]')).toBeTruthy()
    expect(form.querySelector('input[name="username"]').placeholder).toBe('Username or e-mail')
    const order = buttons(page)
    expect(order).toContain('Sign in')
    expect(order).not.toContain('Sign in with passkey')
    expect(order).not.toContain('Use a code from your other device')
    expect(order).not.toContain('Create new profile')
    expect(page.textContent).not.toContain('Each profile keeps')
    expect(page.textContent).not.toContain('Are you a client?')
  })
  it('the very first profile needs no code', () => {
    mocks.config = { staff_only: true, invite_only: false }
    const page = mount(<Login />)
    act(() => button(page, 'New staff profile').click())
    expect(page.querySelector('input[aria-label="Staff invite code"]')).toBeNull()
    expect(page.textContent).toContain('first profile')
  })
})
