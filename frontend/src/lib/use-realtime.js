import { useEffect, useRef } from 'react'
import { subscribe } from './realtime.js'

/**
 * Re-runs `refresh` whenever the realtime stream (re)connects, and whenever a check-in lands
 * that `wants(data)` accepts (all of them when it is left out). The latest `refresh` and `wants`
 * are always used, so callers need not memoise them. `enabled` false keeps the stream closed.
 */
export function useCheckins(refresh, wants, enabled = true) {
  const ref = useRef({ refresh, wants })
  ref.current = { refresh, wants }
  useEffect(() => {
    if (!enabled) return
    // Also on the first connect: the stream may open a moment after the view's own read, and a
    // message sent in between would otherwise be missed. One extra small GET.
    const offConnect = subscribe('connect', () => ref.current.refresh())
    const offCheckin = subscribe('checkin', d => { if (!ref.current.wants || ref.current.wants(d)) ref.current.refresh(d) })
    return () => { offConnect(); offCheckin() }
  }, [enabled])
}

/** Runs `fn(data)` on every realtime event of one name (`goal`, `assignment`…) while mounted. */
export function useRealtimeEvent(event, fn, enabled = true) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (!enabled) return
    return subscribe(event, d => ref.current(d))
  }, [event, enabled])
}
