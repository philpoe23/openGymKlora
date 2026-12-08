import { describe, it, expect } from 'vitest'
import { answerText, exportColumns, responsesCsv, responsesPrintHTML, exportName, newField, newForm } from './forms.js'

const form = { title: 'Check-in', description: '', fields: [
  { id: 'h', type: 'heading', label: 'Week' },
  { id: 'sleep', type: 'scale', label: 'Sleep', min: 1, max: 10 },
  { id: 'pain', type: 'yesno', label: 'Pain?' },
  { id: 'days', type: 'multi', label: 'Days', options: ['Mon', 'Wed'] },
  { id: 'note', type: 'long', label: 'Notes, "anything"' },
] }
const old = { id: 'old', type: 'short', label: 'Removed question' }
const responses = [
  { client: { name: 'Sam Lee' }, at: new Date(2026, 11, 8, 9, 5).getTime(), fields: form.fields, answers: { sleep: 7, pain: false, days: ['Mon', 'Wed'], note: 'Tired,\nbut ok' } },
  { client: { name: 'Nina' }, at: new Date(2026, 11, 1, 18, 0).getTime(), fields: [...form.fields, old], answers: { old: '=SUM(A1)', pain: true } },
]

describe('form answers as text', () => {
  it('reads each kind', () => {
    expect(answerText(form.fields[1], 7)).toBe('7 / 10')
    expect(answerText(form.fields[2], false)).toBe('No')
    expect(answerText(form.fields[3], ['Mon', 'Wed'])).toBe('Mon; Wed')
    expect(answerText(form.fields[4], undefined)).toBe('')
  })
  it('keeps a column for a question an older answer had, headings aside', () => {
    expect(exportColumns(form, responses).map(c => c.id)).toEqual(['sleep', 'pain', 'days', 'note', 'old'])
  })
})

describe('the CSV', () => {
  const csv = responsesCsv(form, responses)
  const lines = csv.replace(/^﻿/, '').split('\r\n')
  it('has a header, a row an answer, quoted where it has to be', () => {
    expect(lines[0]).toBe('Client,Sent,Sleep,Pain?,Days,"Notes, ""anything""",Removed question')
    expect(lines[1]).toBe('Sam Lee,2026-12-08 09:05,7 / 10,No,Mon; Wed,"Tired,\nbut ok",')
  })
  it('defuses a cell a spreadsheet would run as a formula', () => {
    expect(csv).toContain(`"'=SUM(A1)"`)
  })
})

describe('the printable page', () => {
  it('has the form, each client, and escapes what they wrote', () => {
    const html = responsesPrintHTML(form, [{ ...responses[0], answers: { note: '<b>hi</b>' } }])
    expect(html).toContain('<h1>Check-in</h1>')
    expect(html).toContain('Sam Lee')
    expect(html).toContain('&lt;b&gt;hi&lt;/b&gt;')
    expect(html).toContain('No answer')
  })
  it('names the file after the form', () => {
    expect(exportName('Weekly check-in!', 'csv', '2026-12-08')).toBe('weekly-check-in-2026-12-08.csv')
    expect(newField('choice').options).toHaveLength(2)
  })
})

describe('a sign-up form', () => {
  it('reads a ticked statement as agreed, and starts as an ordinary form', () => {
    expect(answerText({ type: 'agree' }, true)).toBe('Agreed')
    expect(answerText({ type: 'agree' }, undefined)).toBe('')
    expect(newForm().onboarding).toBe(false)
  })
})
