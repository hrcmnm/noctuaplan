import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import sample from '../../../internal/sample/embedded-linux-bringup.yaml?raw'
import { forSave, setBaseline } from '../lib/edit'
import { remove } from '../lib/tree'
import { dep, doc, run, task } from '../lib/fixtures'
import { computeSchedule } from '../lib/schedule'
import type { Doc } from '../lib/types'

describe('dependency cascade', () => {
  it('computes each relationship type with lag and lead', () => {
    const { t } = run(doc([
      task('a', { duration: 5 }), // Mon 4 - Fri 8
      task('fs', { duration: 2, predecessors: [dep('a', 'FS', 2)] }),
      task('fsLead', { duration: 2, predecessors: [dep('a', 'FS', -2)] }),
      task('ss', { duration: 2, predecessors: [dep('a', 'SS', 1)] }),
      task('ff', { duration: 2, predecessors: [dep('a', 'FF', -1)] }),
      task('sf', { duration: 2, start_no_earlier_than: '2027-01-04', predecessors: [dep('a', 'SF', 4)] }),
    ]))
    expect([t('fs').start, t('fs').end]).toEqual(['2027-01-13', '2027-01-14'])
    expect(t('fsLead').start).toBe('2027-01-07')
    expect(t('ss').start).toBe('2027-01-05')
    expect([t('ff').start, t('ff').end]).toEqual(['2027-01-06', '2027-01-07'])
    expect([t('sf').start, t('sf').end]).toEqual(['2027-01-06', '2027-01-07'])
  })

  it('moves successors both ways, but not before their own requested start', () => {
    const tasks = (length: number, snet?: string) => doc([
      task('a', { duration: length }),
      task('b', { predecessors: [dep('a')], start_no_earlier_than: snet }),
    ])
    expect(run(tasks(5)).t('b').start).toBe('2027-01-11')
    expect(run(tasks(1)).t('b').start).toBe('2027-01-05')
    expect(run(tasks(1, '2027-01-08')).t('b')).toMatchObject({ start: '2027-01-08', pushed: false })
    expect(run(tasks(10, '2027-01-08')).t('b')).toMatchObject({ start: '2027-01-18', pushed: true })
  })

  it('skips holidays', () => {
    const { t } = run(doc([task('a', { duration: 3 }), task('b', { predecessors: [dep('a')] })], ['2027-01-05', '2027-01-08']))
    expect(t('a').end).toBe('2027-01-07')
    expect(t('b').start).toBe('2027-01-11')
  })

  it('dates milestones at the start or end of a day depending on what drives them', () => {
    const { t } = run(doc([
      task('kickoff', { duration: 0 }),
      task('work', { duration: 5, predecessors: [dep('kickoff')] }),
      task('done', { duration: 0, predecessors: [dep('work')] }),
      task('after', { predecessors: [dep('done')] }),
      task('fixed', { duration: 0, start_no_earlier_than: '2027-01-11', predecessors: [dep('work')] }),
    ]))
    expect(t('kickoff').start).toBe('2027-01-04')
    expect(t('work').start).toBe('2027-01-04')
    expect([t('done').start, t('done').end, t('done').milestone]).toEqual(['2027-01-08', '2027-01-08', true])
    expect(t('after').start).toBe('2027-01-11')
    expect(t('fixed').start).toBe('2027-01-11')
  })

  it('applies a summary dependency to everything inside it, and waits for a whole summary', () => {
    const { t } = run(doc([
      task('a', { duration: 3 }),
      task('group', { predecessors: [dep('a')] }),
      task('g1', { parent_id: 'group' }),
      task('g2', { parent_id: 'group', duration: 4 }),
      task('next', { predecessors: [dep('group')] }),
    ]))
    expect([t('g1').start, t('g2').start]).toEqual(['2027-01-07', '2027-01-07'])
    expect(t('next').start).toBe('2027-01-13')
  })

  it('leaves out circular dependencies and reports them', () => {
    const loops: Doc[] = [
      doc([task('a', { predecessors: [dep('b')] }), task('b', { predecessors: [dep('a')] })]),
      doc([task('p'), task('c', { parent_id: 'p', predecessors: [dep('p')] })]),
      doc([task('p', { predecessors: [dep('c')] }), task('c', { parent_id: 'p' })]),
    ]
    for (const d of loops) {
      const { s } = run(d)
      expect(s.ignored).toHaveLength(1)
      expect(s.ignored[0].path.length).toBeGreaterThan(1)
      for (const c of s.tasks.values()) expect(c.start >= '2027-01-04').toBe(true)
    }
  })
})

describe('summary roll-ups', () => {
  const d = doc([
    task('p'),
    task('a', { parent_id: 'p', duration: 2, percent_complete: 100, est_cost: 0.1, est_hours: 8, baseline_start: '2027-01-04', baseline_end: '2027-01-05' }),
    task('q', { parent_id: 'p' }),
    task('b', { parent_id: 'q', duration: 6, percent_complete: 50, est_cost: 0.2, est_hours: 4, predecessors: [dep('a')] }),
    task('m', { parent_id: 'q', duration: 0, predecessors: [dep('b')] }),
  ])

  it('rolls dates, duration, progress, cost and hours up every level', () => {
    const { t } = run(d)
    expect(t('p')).toMatchObject({ summary: true, start: '2027-01-04', end: '2027-01-13', duration: 8, percent: 63, cost: 0.3, hours: 12 })
    expect(t('q')).toMatchObject({ start: '2027-01-06', end: '2027-01-13', duration: 6, percent: 50, cost: 0.2 })
    expect([t('p').baselineStart, t('p').baselineEnd]).toEqual(['2027-01-04', '2027-01-05'])
  })

  it('numbers the hierarchy', () => {
    const { t } = run(d)
    expect(['p', 'a', 'q', 'b', 'm'].map((id) => t(id).wbs)).toEqual(['1', '1.1', '1.2', '1.2.1', '1.2.2'])
  })

  it('saves derived dates on leaves and nothing derived on summaries', () => {
    const saved = forSave(d, computeSchedule(d))
    expect(saved.tasks[0]).toEqual({ id: 'p', name: 'p', status: 'not_started' })
    expect(saved.tasks[3]).toMatchObject({ start: '2027-01-06', end: '2027-01-13' })
  })

  it('treats a summary of same-day milestones as zero length', () => {
    const { t } = run(doc([task('p'), task('m', { parent_id: 'p', duration: 0 })]))
    expect(t('p').duration).toBe(0)
  })
})

describe('critical path method', () => {
  const { t, s } = run(doc([
    task('a', { duration: 2 }),
    task('long', { duration: 5, predecessors: [dep('a')] }),
    task('short', { duration: 2, predecessors: [dep('a')] }),
    task('end', { duration: 1, predecessors: [dep('long'), dep('short')] }),
  ]))

  it('finds early and late dates and total float', () => {
    expect(t('short')).toMatchObject({ earlyStart: '2027-01-06', earlyFinish: '2027-01-07', lateStart: '2027-01-11', lateFinish: '2027-01-12', float: 3, critical: false })
    for (const id of ['a', 'long', 'end']) expect(t(id)).toMatchObject({ float: 0, critical: true })
  })

  it('marks only driving links between critical tasks', () => {
    expect(s.links.filter((l) => l.critical).map((l) => `${l.pred}>${l.succ}`)).toEqual(['a>long', 'long>end'])
  })

  it('handles start-to-start, finish-to-finish and summary links', () => {
    const { t } = run(doc([
      task('p'),
      task('p1', { parent_id: 'p', duration: 3 }),
      task('p2', { parent_id: 'p', duration: 1 }),
      task('ss', { duration: 10, predecessors: [dep('p1', 'SS', 1)] }),
      task('ff', { duration: 2, predecessors: [dep('ss', 'FF')] }),
    ]))
    expect(t('p1').float).toBe(0)
    expect(t('p2').float).toBe(10)
    expect(t('p').critical).toBe(true)
    expect(t('ss').float).toBe(0)
    expect(t('ff').float).toBe(0)
  })

  it('never reports negative float', () => {
    for (const c of s.tasks.values()) expect(c.float).toBeGreaterThanOrEqual(0)
  })
})

describe('calendars and dependency graphs', () => {
  it('applies lag and lead in working days across weekends and holidays', () => {
    // Fri 8 Jan is a holiday, so the predecessor runs Mon 4 to Thu 7.
    const { t } = run(doc([
      task('a', { duration: 4 }),
      task('lag', { predecessors: [dep('a', 'FS', 2)] }),
      task('lead', { predecessors: [dep('a', 'FS', -1)] }),
    ], ['2027-01-08']))
    expect(t('a').end).toBe('2027-01-07')
    expect(t('lag').start).toBe('2027-01-13')
    expect(t('lead').start).toBe('2027-01-07')
  })

  it('honours a custom workweek', () => {
    const d = doc([task('a', { duration: 3 }), task('b', { predecessors: [dep('a')] })])
    d.project.calendar.workdays = ['sat', 'sun']
    const { t } = run(d)
    expect([t('a').start, t('a').end, t('b').start]).toEqual(['2027-01-09', '2027-01-16', '2027-01-17'])
  })

  it('takes the latest of several predecessors in a diamond', () => {
    const { t } = run(doc([
      task('a'),
      task('quick', { duration: 1, predecessors: [dep('a')] }),
      task('slow', { duration: 4, predecessors: [dep('a')] }),
      task('join', { predecessors: [dep('quick'), dep('slow')] }),
    ]))
    expect(t('join').start).toBe('2027-01-11')
    expect([t('quick').float, t('slow').float, t('join').float]).toEqual([3, 0, 0])
  })

  it('breaks a three-task loop once and schedules the rest', () => {
    const { s, t } = run(doc([
      task('a', { predecessors: [dep('c')] }),
      task('b', { predecessors: [dep('a')] }),
      task('c', { predecessors: [dep('b')] }),
      task('d', { predecessors: [dep('c')] }),
    ]))
    expect(s.ignored).toHaveLength(1)
    expect(s.links).toHaveLength(3)
    expect(t('d').start > t('c').end).toBe(true)
  })
})

describe('baselines and parents that lose their children', () => {
  it('captures leaf dates, which later schedule changes leave alone', () => {
    const d = doc([task('p'), task('a', { parent_id: 'p', duration: 2 }), task('b', { parent_id: 'p', predecessors: [dep('a')] })])
    setBaseline(d, computeSchedule(d))
    d.tasks[1].duration = 5
    const { t } = run(d)
    expect([t('b').baselineStart, t('b').start]).toEqual(['2027-01-06', '2027-01-11'])
    expect([t('p').baselineEnd, t('p').end]).toEqual(['2027-01-06', '2027-01-11'])
  })

  it('turns an emptied parent back into an ordinary task', () => {
    const d = doc([task('p'), task('a', { parent_id: 'p', duration: 7, est_cost: 3 })])
    d.tasks = remove(d.tasks, new Set(['a']))
    expect(run(d).t('p')).toMatchObject({ summary: false, duration: 1, cost: 0, start: '2027-01-04', end: '2027-01-04' })
  })

  it('computes an empty project', () => {
    expect(computeSchedule(doc([]))).toMatchObject({ links: [], ignored: [], start: '2027-01-04', end: '2027-01-04' })
  })
})

describe('sample project', () => {
  const file = parse(sample) as Doc

  it('stores exactly the dates the engine computes, without loops', () => {
    const schedule = computeSchedule(file)
    expect(schedule.ignored).toEqual([])
    expect(forSave(file, schedule).tasks).toEqual(file.tasks)
    for (const c of schedule.tasks.values()) expect(c.float).toBeGreaterThanOrEqual(0)
  })

  it('schedules 2,000 tasks quickly', () => {
    const tasks = Array.from({ length: 2000 }, (_, i) =>
      i % 20 === 0 ? task(`t${i}`) : task(`t${i}`, { parent_id: `t${i - (i % 20)}`, duration: 1 + (i % 5), predecessors: i > 20 ? [dep(`t${i - 20}`)] : undefined }),
    )
    const started = performance.now()
    computeSchedule(doc(tasks))
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
