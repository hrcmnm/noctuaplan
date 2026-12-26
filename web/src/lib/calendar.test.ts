import { describe, expect, it } from 'vitest'
import { WorkCalendar, isISODate, toDay, toISO, weekday } from './calendar'

const cal = new WorkCalendar({ workdays: ['mon', 'tue', 'wed', 'thu', 'fri'], holidays: [{ date: '2027-01-06' }] })

describe('WorkCalendar', () => {
  it('skips weekends and holidays', () => {
    const monday = cal.indexOf(toDay('2027-01-04'))
    expect([0, 1, 2, 3, 4].map((n) => toISO(cal.dayAt(monday + n)))).toEqual(['2027-01-04', '2027-01-05', '2027-01-07', '2027-01-08', '2027-01-11'])
    expect(cal.indexOf(toDay('2027-01-09'))).toBe(cal.indexOf(toDay('2027-01-11')))
  })

  it('counts inclusive working days', () => {
    expect(cal.count('2027-01-04', '2027-01-11')).toBe(5)
    expect(cal.count('2027-01-09', '2027-01-10')).toBe(0)
    expect(cal.count('2027-01-11', '2027-01-04')).toBe(0)
  })

  it('handles seven-day and single-day weeks', () => {
    const sundays = new WorkCalendar({ workdays: ['sun'] })
    expect(sundays.count('2027-01-01', '2027-01-31')).toBe(5)
    expect(weekday(toDay('2027-01-03'))).toBe(6)
  })

  it('validates dates', () => {
    expect(isISODate('2027-02-28')).toBe(true)
    expect(isISODate('2027-02-29')).toBe(false)
    expect(isISODate('2027-2-1')).toBe(false)
    expect(isISODate('1980-01-01')).toBe(false)
  })
})
