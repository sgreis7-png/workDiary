import { describe, it, expect } from 'vitest'
import {
  COOPS_KEY, DEFAULT_TASKS, HOUSE_PCT_KEY, PROGRESS_KEY,
  addMatrixTask, missingStandardTasks, restoreStandardTasks, bdActive, computedPct, coopMatrix, defaultCoop, removeMatrixTask, renameMatrixTask, setMatrixCell, defaultProgressRows, filledMissing, parseCoops, parseMissing, parseProgress, reasonLabel, taskLabel,
} from './reportTables'
import { COOP_TEMPLATE } from '../traffic/wbs'

describe('parseProgress', () => {
  it('seeds the coop template when the key is absent', () => {
    const rows = parseProgress(undefined, 'he')
    expect(rows).toHaveLength(9)
    expect(rows[0]).toEqual({ task: 'עבודות בטון', pct: 0, remarks: '' })
    expect(parseProgress(undefined, 'en')[2].task).toBe('Structure works')
    expect(DEFAULT_TASKS.map((t) => t.he)).toEqual(COOP_TEMPLATE.map((t) => t.name_he))
  })
  it('keeps an explicitly emptied table empty', () => {
    expect(parseProgress('[]', 'he')).toEqual([])
  })
  it('round-trips serialized rows', () => {
    const rows = [{ task: 'System', pct: 80, remarks: 'ok' }]
    expect(parseProgress(JSON.stringify(rows), 'en')).toEqual(rows)
  })
  it('clamps pct to 0-100 and survives garbage', () => {
    expect(parseProgress(JSON.stringify([{ task: 'x', pct: 250 }]), 'en')[0].pct).toBe(100)
    expect(parseProgress(JSON.stringify([{ task: 'x', pct: -5 }]), 'en')[0].pct).toBe(0)
    expect(parseProgress('not json', 'en')).toHaveLength(DEFAULT_TASKS.length) // falls back to defaults
  })
})

describe('taskLabel with legacy names', () => {
  it('passes a legacy name through verbatim — relabeling it would corrupt the historical record', () => {
    expect(taskLabel('גמר קורות בטון', 'he')).toBe('גמר קורות בטון')
    expect(taskLabel('Ceiling covering', 'he')).toBe('Ceiling covering')
    expect(taskLabel('ציוד BD', 'en')).toBe('BD equipment') // current template name, not legacy — still maps
    expect(taskLabel('ציוד פנים', 'en')).toBe('ציוד פנים')  // renamed away in 0076: history, left as filed
    expect(taskLabel('משהו מותאם', 'he')).toBe('משהו מותאם')
  })
  it('defaultCoop takes a DB template when given', () => {
    const tpl = [{ id: 'x', project_type: 'hatchery', sort_order: 1, name_he: 'מדגרה א', name_en: 'Hatchery A', critical: false, active: true }]
    expect(defaultCoop('he', 1, tpl).rows.map((r) => r.task)).toEqual(['מדגרה א'])
  })
})

// The entry page shows coops side by side. A cell landing under the wrong coop, or a
// task dropped because another coop lacks it, would misreport a site's progress to the
// office with nothing on screen to give the mistake away.
describe('coopMatrix', () => {
  const row = (task: string, pct: number) => ({ task, pct, remarks: '' })
  const coop = (name: string, rows: ReturnType<typeof row>[], bd: ReturnType<typeof row>[] = []) => ({ name, pct: 0, rows, bd })
  it('lines each task up under its own coop and leaves a gap where a coop lacks it', () => {
    const m = coopMatrix([
      coop('לול 1', [row('שלד', 100), row('גג', 50)]),
      coop('לול 2', [row('גג', 20), row('ניקוז', 10)]),
    ], 'rows')
    expect(m.map((r) => r.task)).toEqual(['שלד', 'גג', 'ניקוז'])
    expect(m.map((r) => r.cells.map((c) => c?.pct ?? null))).toEqual([[100, null], [50, 20], [null, 10]])
  })
  it('keeps a task name repeated inside one coop as separate rows', () => {
    const m = coopMatrix([coop('לול 1', [row('גג', 10), row('גג', 90)]), coop('לול 2', [row('גג', 40)])], 'rows')
    expect(m.map((r) => r.cells.map((c) => c?.pct ?? null))).toEqual([[10, 40], [90, null]])
  })
  it('pivots the BD sub-form separately from the structure rows', () => {
    const m = coopMatrix([coop('לול 1', [row('שלד', 1)], [row('מערכת', 60)]), coop('לול 2', [row('שלד', 2)])], 'bd')
    expect(m).toEqual([{ task: 'מערכת', cells: [row('מערכת', 60), null] }])
  })
})

describe('parseCoops', () => {
  it('returns [] when the entry has no progress data at all', () => {
    expect(parseCoops({}, 'he')).toEqual([])
  })
  it('round-trips the per-coop format; totals derive from the tasks, not the stored number', () => {
    const coops = [
      // stored pct 75 is a hand-typed relic — the tasks say (100+40)/2 = 70
      { name: 'לול 1', pct: 75, rows: [{ task: 'כיסוי גג', pct: 100, remarks: '' }], bd: [{ task: 'מערכת', pct: 40, remarks: '' }] },
      { name: 'לול 2', pct: 25, rows: [], bd: [] }, // no tasks at all → stored pct survives
    ]
    expect(parseCoops({ [COOPS_KEY]: JSON.stringify(coops) }, 'he')).toEqual([
      { ...coops[0], pct: 70 },
      coops[1],
    ])
  })
  it('falls back to legacy flat keys as a single coop', () => {
    const legacy = {
      [PROGRESS_KEY]: JSON.stringify([{ task: 'System', pct: 80, remarks: '' }]),
      [HOUSE_PCT_KEY]: '70',
    }
    // standard task names are normalized to the requested language ('System' → 'מערכת')
    expect(parseCoops(legacy, 'he')).toEqual([
      { name: 'לול 1', pct: 70, rows: [{ task: 'מערכת', pct: 80, remarks: '' }], bd: [] },
    ])
  })
  it('names unnamed coops by position and clamps pct', () => {
    const raw = JSON.stringify([{ pct: 999, rows: 'garbage' }, { name: '', pct: -3 }])
    expect(parseCoops({ [COOPS_KEY]: raw }, 'en')).toEqual([
      { name: 'Coop 1', pct: 100, rows: [], bd: [] },
      { name: 'Coop 2', pct: 0, rows: [], bd: [] },
    ])
  })
  it('seeds a default coop with the standard task list and the BD sub-form', () => {
    const c = defaultCoop('he')
    expect(c.name).toBe('לול 1')
    expect(c.pct).toBe(0)
    expect(c.rows).toEqual(defaultProgressRows('he'))
    expect(c.bd.map((r) => r.task)).toContain('מסועי זבל')
    expect(bdActive(c.bd)).toBe(false)
    expect(bdActive([{ task: 'מערכת', pct: 10, remarks: '' }])).toBe(true)
  })
})

describe('computedPct', () => {
  const r = (pct: number) => ({ task: 'x', pct, remarks: '' })
  it('averages the construction tasks', () => {
    expect(computedPct([r(100), r(0)], [])).toBe(50)
    expect(computedPct([r(100), r(100), r(100), r(100), r(0), r(5), r(0), r(10), r(0)], [])).toBe(46)
  })
  it('ignores an untouched all-zero BD table but counts a started one', () => {
    expect(computedPct([r(100)], [r(0), r(0)])).toBe(100)
    expect(computedPct([r(100)], [r(40)])).toBe(70)
    expect(computedPct([r(100)], [{ task: 'x', pct: 0, remarks: 'הוזמן' }, r(0)])).toBe(33)
  })
  it('is 0 when nothing was entered', () => {
    expect(computedPct([], [])).toBe(0)
  })
})

describe('parseMissing / filledMissing', () => {
  it('is empty by default and survives garbage', () => {
    expect(parseMissing(undefined)).toEqual([])
    expect(parseMissing('oops')).toEqual([])
  })
  it('round-trips rows and filters untouched ones', () => {
    const rows = [
      { code: '', desc: '', amount: '', reason: '' },       // untouched → dropped
      { code: '123', desc: 'motor', amount: '2', reason: '4' },
      { code: '', desc: '', amount: '', reason: '1' },      // reason only → kept
    ]
    const parsed = parseMissing(JSON.stringify(rows))
    expect(parsed).toEqual(rows)
    expect(filledMissing(parsed)).toEqual([rows[1], rows[2]])
  })
})

describe('reasonLabel', () => {
  it('maps ids per language, empty for unknown', () => {
    expect(reasonLabel('1', 'en')).toBe('Damaged on site')
    expect(reasonLabel('4', 'he')).toBe('לא סופק מספיק')
    expect(reasonLabel('9', 'he')).toBe('')
  })
})

describe('matrix editing', () => {
  // The form edits coops through the side-by-side grid, but each coop is still stored as
  // its own row list. An edit that lands in the wrong coop silently corrupts a site's
  // progress — and the traffic-light report is computed from these numbers.
  const coop = (name: string, tasks: string[]) =>
    ({ name, pct: 0, rows: tasks.map((task) => ({ task, pct: 0, remarks: '' })), bd: [] })

  it('changes only the cell in the chosen coop and recomputes that coop total', () => {
    const coops = [coop('A', ['x', 'y']), coop('B', ['x', 'y'])]
    const [rx] = coopMatrix(coops, 'rows')
    const next = setMatrixCell(coops, 'rows', rx, 1, { pct: 80, remarks: 'ok' })
    expect(next[0]).toBe(coops[0])
    expect(next[1].rows).toEqual([{ task: 'x', pct: 80, remarks: 'ok' }, { task: 'y', pct: 0, remarks: '' }])
    expect(next[1].pct).toBe(40)
  })

  it('adds the task to a coop that lacked it instead of dropping the input', () => {
    const coops = [coop('A', ['x', 'z']), coop('B', ['x'])]
    const rz = coopMatrix(coops, 'rows')[1]
    expect(rz.cells[1]).toBeNull()
    const next = setMatrixCell(coops, 'rows', rz, 1, { pct: 50 })
    expect(next[1].rows).toEqual([{ task: 'x', pct: 0, remarks: '' }, { task: 'z', pct: 50, remarks: '' }])
  })

  it('renames and removes a task across all coops, leaving other rows alone', () => {
    const coops = [coop('A', ['x', 'y']), coop('B', ['x', 'y'])]
    const ry = coopMatrix(coops, 'rows')[1]
    const renamed = renameMatrixTask(coops, 'rows', ry, 'w')
    expect(renamed.map((c) => c.rows.map((r) => r.task))).toEqual([['x', 'w'], ['x', 'w']])
    const removed = removeMatrixTask(coops, 'rows', ry)
    expect(removed.map((c) => c.rows.map((r) => r.task))).toEqual([['x'], ['x']])
  })

  it('a new row lines up as one grid row across coops', () => {
    const coops = addMatrixTask([coop('A', ['x']), coop('B', ['x'])], 'rows')
    const m = coopMatrix(coops, 'rows')
    expect(m).toHaveLength(2)
    expect(m[1].cells.every((c) => c && c.task === '')).toBe(true)
  })
})

describe('restoreStandardTasks', () => {
  it('puts a deleted standard row back in its place at 0%, keeping the others', () => {
    const c = defaultCoop('he', 1)
    c.rows[0].pct = 40
    const deleted = c.rows[2].task
    const cut = [{ ...c, rows: c.rows.filter((_, i) => i !== 2) }]
    expect(missingStandardTasks(cut)).toBe(true)
    const [back] = restoreStandardTasks(cut, 'he')
    expect(back.rows.map((r) => r.task)).toEqual(c.rows.map((r) => r.task))
    expect(back.rows[2]).toEqual({ task: deleted, pct: 0, remarks: '' })
    expect(back.rows[0].pct).toBe(40)
    expect(missingStandardTasks([back])).toBe(false)
  })
  it('keeps custom rows and treats an English-named task as present', () => {
    const c = defaultCoop('he', 1)
    const rows = [{ task: DEFAULT_TASKS[0].en, pct: 10, remarks: '' }, { task: 'משימה שלי', pct: 5, remarks: 'x' }]
    const [back] = restoreStandardTasks([{ ...c, rows }], 'he')
    expect(back.rows.filter((r) => r.task === DEFAULT_TASKS[0].he || r.task === DEFAULT_TASKS[0].en)).toHaveLength(1)
    expect(back.rows.some((r) => r.task === 'משימה שלי' && r.remarks === 'x')).toBe(true)
    expect(back.rows).toHaveLength(DEFAULT_TASKS.length + 1)
  })
  it('restores deleted BD rows but leaves a never-opened empty BD list empty', () => {
    const c = defaultCoop('he', 1)
    const [a] = restoreStandardTasks([{ ...c, bd: c.bd.slice(1) }], 'he')
    expect(a.bd).toHaveLength(c.bd.length)
    const [b] = restoreStandardTasks([{ ...c, bd: [] }], 'he')
    expect(b.bd).toEqual([])
  })
})
