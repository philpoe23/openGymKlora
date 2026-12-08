// Klora: how a program the trainer sends lands on the client's week.
//
// The trainer picks one of three when she sends it (api/training.js normalizeSchedule):
//   { mode: 'days', week }   she pins each program day to weekdays; the bundle carries the week
//   { mode: 'perWeek', days } a target: the client picks that many weekdays when adding it
//   no schedule              the client's week is left alone
// A week is the plan's own shape: { [getDay() 0..6]: [routineId] }.

import { weekOrder, MONDAY } from './format.js'

const WEEKDAY = /^[0-6]$/

/**
 * The week for a pinned schedule, from the trainer's picks per program day
 * (`pins` { [routineId]: [weekday] }). Days on a weekday keep the program's order.
 */
export function weekFromPins(routineIds, pins) {
  const week = {}
  for (const rid of routineIds || []) {
    for (const d of [...new Set([].concat(pins?.[rid] || []).map(String))]) {
      if (!WEEKDAY.test(d)) continue
      ;(week[d] ||= []).push(rid)
    }
  }
  return week
}

/** The reverse: which weekdays each program day sits on in `week`. */
export function pinsFromWeek(week) {
  const pins = {}
  for (const [d, v] of Object.entries(week || {})) {
    if (!WEEKDAY.test(d)) continue
    for (const rid of [].concat(v)) (pins[rid] ||= []).push(+d)
  }
  return pins
}

/**
 * A target of N days a week made concrete: the program days go onto the weekdays the client
 * chose, in order through the week (`ws` its first day), and round again when the program has
 * fewer days than the week. Three days on Mon/Wed/Fri with A/B: A, B, A.
 */
export function weekFromChosenDays(routineIds, days, ws = MONDAY) {
  const ids = (routineIds || []).filter(Boolean)
  const chosen = new Set((days || []).map(Number))
  const week = {}
  if (!ids.length) return week
  let n = 0
  for (const d of weekOrder(ws)) {
    if (!chosen.has(d)) continue
    week[d] = [ids[n % ids.length]]
    n++
  }
  return week
}

/** A schedule worth sending, or null: a pinned week with no day on it means none. */
export function cleanSchedule(mode, { pins, routineIds, perWeek } = {}) {
  if (mode === 'perWeek') {
    const days = Math.round(+perWeek)
    return days >= 1 && days <= 7 ? { mode: 'perWeek', days } : null
  }
  if (mode === 'days') {
    const week = weekFromPins(routineIds, pins)
    return Object.keys(week).length ? { mode: 'days', week } : null
  }
  return null
}

/** The weekdays of a schedule's week in display order, each { day, ids }. */
export function weekRows(week, ws = MONDAY) {
  return weekOrder(ws).filter(d => [].concat(week?.[d] || []).length).map(d => ({ day: d, ids: [].concat(week[d]) }))
}
