// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Login from './Login.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/* The sign-in screen with password sign-in (#118). Only an instance that advertises
   `password_login` shows a way in; there, the sign-in form is on the page itself, and creating a
   profile asks for a name, an e-mail and a password. */
const mocks = vi.hoisted(() => {
  const state = { config: null, sheets: [] }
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
  api: vi.fn(), passwordLogin: vi.fn(), passwordRegister: vi.fn(), passwordResetRedeem: vi.fn(),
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

beforeEach(() => { mocks.config = null; mocks.sheets.length = 0 })
afterEach(() => { act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) }) })

describe('Login with password sign-in', () => {
  it('an instance without it has no way in but the local one, and says so', () => {
    const page = mount(<Login />)
    expect(buttons(page)).not.toContain('Sign in')
    expect(page.querySelector('input[autocomplete="current-password"]')).toBeNull()
    expect(page.textContent).toContain('You can still use Klora locally on this device.')
    expect(buttons(page)).toContain('Continue without account')
    mocks.config = { allow_guest: false }
    const closed = mount(<Login />)
    expect(closed.textContent).toContain('This server does not take sign-ins from this browser.')
  })

  it('the sign-in form is right on the page', () => {
    mocks.config = { password_login: true, allow_guest: true }
    const page = mount(<Login />)
    expect(buttons(page).slice(0, 2)).toEqual(['Sign in', 'Create new profile'])
    expect(page.querySelector('h3').textContent).toBe('Sign in with password')
    expect(page.querySelector('input[autocomplete="username"]')).toBeTruthy()
    expect(page.querySelector('input[autocomplete="current-password"]')).toBeTruthy()
    expect(buttons(page)).toContain('Forgot your password?')
    expect(mocks.sheets).toHaveLength(0)
  })

  it('creating a profile is the password form, with a required e-mail', () => {
    mocks.config = { password_login: true, invite_only: true }
    const page = mount(<Login />)
    act(() => button(page, 'Create new profile').click())
    // The sign-in / join switch is the only segmented control on the page.
    expect(page.querySelectorAll('.seg').length).toBe(1)
    expect(buttons(page)).toContain('Create profile')
    expect(page.querySelector('input[placeholder="Invite code"]')).toBeTruthy()
    expect(page.querySelector('input[placeholder="E-mail address"]')).toBeTruthy()
    expect(page.querySelector('input[autocomplete="new-password"]')).toBeTruthy()
  })
})
