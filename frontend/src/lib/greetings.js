import { DAY_LINES, ANY_LINES } from './greetings-data.js'

/* The line under "Hi {name}": the same one all day for a person (so it doesn't flicker on every
   visit), a different one tomorrow, and different people see different lines on the same day.
   Three days in five it is about the weekday. */
const hash = s => { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) } return h >>> 0 }
const pad = n => String(n).padStart(2, '0')

export function greetingFor(date = new Date(), seed = '') {
  const day = date.getDay()
  const key = `${seed}|${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const h = hash(key)
  const lines = DAY_LINES[day]
  return h % 5 < 3 ? lines[(h >>> 3) % lines.length] : ANY_LINES[(h >>> 3) % ANY_LINES.length]
}
