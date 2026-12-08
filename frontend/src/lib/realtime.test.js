import { describe, it, expect } from 'vitest'
import { sseParser, backoff } from './realtime.js'

const collect = () => {
  const events = [], retries = []
  return { events, retries, feed: sseParser(e => events.push(e), ms => retries.push(ms)) }
}

describe('sseParser', () => {
  it('reads the server\'s connect and checkin events, JSON-parsed', () => {
    const { events, retries, feed } = collect()
    feed('retry: 3000\nevent: connect\ndata: {"clientId":"rt1"}\n\n')
    feed('event: checkin\ndata: {"client":"u1","message":{"id":"m1","from":"client","text":"Legs done"}}\n\n')
    expect(retries).toEqual([3000])
    expect(events).toEqual([
      { event: 'connect', data: { clientId: 'rt1' } },
      { event: 'checkin', data: { client: 'u1', message: { id: 'm1', from: 'client', text: 'Legs done' } } }
    ])
  })

  it('holds an event split across chunks until its blank line arrives', () => {
    const { events, feed } = collect()
    feed('event: chec')
    feed('kin\ndata: {"a"')
    expect(events).toEqual([])
    feed(':1}\n')
    expect(events).toEqual([])
    feed('\n')
    expect(events).toEqual([{ event: 'checkin', data: { a: 1 } }])
  })

  it('skips heartbeat comments and tolerates CRLF', () => {
    const { events, feed } = collect()
    feed(': ping\n\n: ping\n\n')
    feed('event: checkin\r\ndata: {"x":2}\r\n\r\n')
    expect(events).toEqual([{ event: 'checkin', data: { x: 2 } }])
  })

  it('joins multi-line data and leaves non-JSON as text', () => {
    const { events, feed } = collect()
    feed('data: hello\ndata: world\n\n')
    expect(events).toEqual([{ event: 'message', data: 'hello\nworld' }])
  })
})

describe('backoff', () => {
  it('doubles from the server\'s hint up to 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(n => backoff(n))).toEqual([3000, 6000, 12000, 24000, 30000, 30000, 30000])
    expect(backoff(0, 1000)).toBe(1000)
  })
})
