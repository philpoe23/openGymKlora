// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/* Klora: an account made before e-mail became the way to sign in has none (needsEmail); it is
   asked for one right after sign-in (spec section 3). The address goes with the password, or on
   its own for an account that has no password. */
const mocks = vi.hoisted(() => ({ api: vi.fn(), setUser: vi.fn(), user: null }))
vi.mock('../lib/api.js', async orig => ({ ...(await orig()), api: (...a) => mocks.api(...a) }))
vi.mock('../store/useStore.js', () => {
  const snap = () => ({ user: mocks.user, setUser: mocks.setUser, config: null })
  const useStore = selector => selector ? selector(snap()) : snap()
  useStore.getState = snap
  return { useStore, hasData: () => false }
})
vi.mock('../sheets.jsx', () => ({ askAddDeviceData: vi.fn(), confirmSheet: vi.fn() }))

import { AddEmailSheet, AddEmailGate } from './AddEmail.jsx'

const mounted = []
function mount(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(el))
  return host
}
const input = (host, placeholder) => host.querySelector(`input[placeholder="${placeholder}"]`)
const type = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
const button = (host, text) => [...host.querySelectorAll('button')].find(b => b.textContent === text)
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

beforeEach(() => { mocks.api.mockReset(); mocks.setUser.mockReset(); mocks.user = null })
afterEach(() => { act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) }) })

describe('AddEmailSheet', () => {
  it('sends the address with the current password and reports done', async () => {
    mocks.api.mockResolvedValue({ ok: true, email: 'bob@x.test' })
    const done = vi.fn()
    const host = mount(<AddEmailSheet user={{ id: 'u', name: 'Bob', needsEmail: true }} hasPassword done={done} />)
    type(input(host, 'E-mail address'), 'bob@x.test')
    type(input(host, 'Your password'), 'bob password 1')
    act(() => button(host, 'Save').click())
    await flush()
    expect(done).toHaveBeenCalled()
    expect(mocks.api).toHaveBeenCalledWith('/api/account/email', expect.objectContaining({ method: 'POST', body: JSON.stringify({ email: 'bob@x.test', current: 'bob password 1' }) }))
  })
  it('asks for no password on an account without one, and sends the address alone', async () => {
    mocks.api.mockResolvedValue({ ok: true, email: 'g@x.test' })
    const done = vi.fn()
    const host = mount(<AddEmailSheet user={{ id: 'u', name: 'G', needsEmail: true }} hasPassword={false} done={done} />)
    expect(input(host, 'Your password')).toBeNull()
    type(input(host, 'E-mail address'), 'g@x.test')
    act(() => button(host, 'Save').click())
    await flush()
    expect(done).toHaveBeenCalled()
    expect(mocks.api).toHaveBeenCalledWith('/api/account/email', expect.objectContaining({ body: JSON.stringify({ email: 'g@x.test' }) }))
  })
  it('shows a taken address', async () => {
    // api() rejects with the status and the server's body on `data` (lib/api.js exchange).
    mocks.api.mockRejectedValue(Object.assign(new Error('taken'), { status: 409, data: { code: 'email-taken' } }))
    const done = vi.fn()
    const host = mount(<AddEmailSheet user={{ id: 'u', name: 'Bob', needsEmail: true }} hasPassword done={done} />)
    type(input(host, 'E-mail address'), 'a@x.test')
    type(input(host, 'Your password'), 'pw pw pw 1')
    act(() => button(host, 'Save').click())
    await flush()
    expect(host.textContent).toMatch(/already uses this e-mail/)
    expect(done).not.toHaveBeenCalled()
  })
  it('says a wrong password plainly', async () => {
    mocks.api.mockRejectedValue(Object.assign(new Error('wrong'), { status: 403, data: { code: 'current-wrong' } }))
    const host = mount(<AddEmailSheet user={{ id: 'u', name: 'Bob', needsEmail: true }} hasPassword done={() => {}} />)
    type(input(host, 'E-mail address'), 'a@x.test')
    type(input(host, 'Your password'), 'nope nope 1')
    act(() => button(host, 'Save').click())
    await flush()
    expect(host.textContent).toContain('Your current password is not right.')
  })
  it('checks the address before asking the server', async () => {
    const host = mount(<AddEmailSheet user={{ id: 'u', name: 'Bob', needsEmail: true }} hasPassword={false} done={() => {}} />)
    type(input(host, 'E-mail address'), 'not an address')
    act(() => button(host, 'Save').click())
    await flush()
    expect(mocks.api).not.toHaveBeenCalled()
    expect(host.textContent).toContain('That is not an e-mail address.')
  })
})

describe('AddEmailGate', () => {
  it('asks the password status, then takes the fresh user once the address is saved', async () => {
    mocks.user = { id: 'u', name: 'Bob', needsEmail: true }
    mocks.api.mockImplementation(async (path, opts) => {
      if (path === '/api/account/password') return { set: true, name: 'Bob', email: null }
      if (path === '/api/account/email') return { ok: true, email: 'bob@x.test' }
      if (path === '/api/me') return { user: { id: 'u', name: 'Bob' } }
      throw new Error('unexpected ' + path + ' ' + JSON.stringify(opts))
    })
    const host = mount(<AddEmailGate />)
    await flush()
    expect(host.textContent).toContain('Add your e-mail')
    type(input(host, 'E-mail address'), 'bob@x.test')
    type(input(host, 'Your password'), 'bob password 1')
    act(() => button(host, 'Save').click())
    await flush()
    expect(mocks.setUser).toHaveBeenCalledWith({ id: 'u', name: 'Bob' })
  })
  it('leaves the password out for an account that has none', async () => {
    mocks.user = { id: 'u', name: 'G', needsEmail: true }
    mocks.api.mockResolvedValue({ set: false, name: 'G', email: null })
    const host = mount(<AddEmailGate />)
    await flush()
    expect(input(host, 'E-mail address')).not.toBeNull()
    expect(input(host, 'Your password')).toBeNull()
  })
})
