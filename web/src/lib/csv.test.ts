import { describe, expect, it } from 'vitest'
import { importCSV, parseCSV, toCSV } from './csv'

describe('CSV', () => {
  it('parses quoting, BOM, CRLF and semicolons', () => {
    expect(parseCSV('\uFEFFa,b\r\n"x, ""y""\nz",2\r\n\r\n')).toEqual([['a', 'b'], ['x, "y"\nz', '2']])
    expect(parseCSV('a;b\n1,5;2')).toEqual([['a', 'b'], ['1,5', '2']])
  })

  it('neutralizes spreadsheet formulas in text, not numbers', () => {
    expect(toCSV([['=1+1', '@x', -2]])).toBe("'=1+1,'@x,-2\r\n")
  })

  it('imports hierarchy, dependencies, values and custom columns', () => {
    const { doc: d, warnings } = importCSV('Row,WBS,Task Name,Status,Assignee,Duration,Predecessors,Notes,Risk\r\n1,1,Phase,,,,,,\r\n2,1.1,\'=cmd,In Review,Ann,3,,"two\nlines",High\r\n3,1.2,B,,,0,2FS+1d,,\r\n', 'Copy')
    expect(warnings).toEqual([])
    expect(d.tasks[1]).toMatchObject({ parent_id: d.tasks[0].id, name: '=cmd', assignee: 'Ann', status: 'in_review', duration: 3, notes: 'two\nlines' })
    expect(Object.values(d.tasks[1].custom!)).toEqual(['High'])
    expect(d.tasks[2].predecessors).toEqual([{ id: d.tasks[1].id, type: 'FS', lag: 1 }])
  })

  it('reads spreadsheet-style headers, indentation and US dates, and reports problems', () => {
    const { doc: d, warnings } = importCSV('Task Name,Start,Finish,Predecessors,% Complete\nTop,,,,\n  Child,1/4/2027,1/8/2027,,50%\n  Other,,,9,\n', 'X')
    expect(d.tasks[1]).toMatchObject({ parent_id: d.tasks[0].id, duration: 5, percent_complete: 50, start_no_earlier_than: '2027-01-04' })
    expect(warnings).toHaveLength(1)
  })
})
