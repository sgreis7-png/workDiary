// Progress-report + missing-material tables. Rows are serialized as JSON strings
// inside the entry's `values` map, so they ride the existing draft persistence
// (IndexedDB), offline queue and Supabase JSONB storage with no schema change.
import type { Lang } from '../i18n'
import { COOP_TEMPLATE, type WbsTemplate } from '../traffic/wbs'

export const PROGRESS_KEY = 'progress_table'      // legacy: single flat table
export const HOUSE_PCT_KEY = 'progress_house_pct'  // legacy: single overall pct
export const COOPS_KEY = 'progress_coops'          // current: per-coop reports
export const MISSING_KEY = 'missing_material'

export interface ProgressRow { task: string; pct: number; remarks: string }
/** bd = the Big Dutchman equipment sub-form ("ציוד BD") nested inside a coop report. */
export interface CoopReport { name: string; pct: number; rows: ProgressRow[]; bd: ProgressRow[] }
export interface MissingRow { code: string; desc: string; amount: string; reason: string }

// Standard coop categories (spec 5.1) — the DB template wbs_templates is the live list;
// this is the seed and the offline fallback.
export const DEFAULT_TASKS: { he: string; en: string }[] = COOP_TEMPLATE.map((t) => ({ he: t.name_he, en: t.name_en }))

// Big Dutchman installation tasks — the "ציוד BD" sub-form inside each coop report.
export const BD_TASKS: { he: string; en: string }[] = [
  { he: 'סט קצה קדמי', en: 'End set front' },
  { he: 'מערכת', en: 'System' },
  { he: 'סט קצה אחורי', en: 'End set rear' },
  { he: 'תאורת FlexLED', en: 'FlexLED lights' },
  { he: 'קיר מחיצה', en: 'Partition wall' },
  { he: 'מסועי זבל', en: 'Manure conveyors' },
  { he: 'הזנה (אוגר וסילו)', en: 'Feed (Auger & Silo)' },
  { he: 'מסוע ביצים', en: 'Egg conveyor' },
  { he: 'איסוף ביצים', en: 'Egg collection' },
]

export const MISSING_REASONS: { id: string; he: string; en: string }[] = [
  { id: '1', he: 'ניזוק באתר', en: 'Damaged on site' },
  { id: '2', he: 'נגנב באתר', en: 'Stolen on site' },
  { id: '3', he: 'הפרש בין רשימת האריזה לכמות בארגז', en: 'Difference between packing list and amount in box' },
  { id: '4', he: 'לא סופק מספיק', en: 'Not enough delivered' },
]

const templateRows = (template?: WbsTemplate[]) =>
  template && template.length ? template.filter((t) => t.active !== false).sort((a, b) => a.sort_order - b.sort_order)
    .map((t) => ({ he: t.name_he, en: t.name_en })) : DEFAULT_TASKS

export const defaultProgressRows = (lang: Lang, template?: WbsTemplate[]): ProgressRow[] =>
  templateRows(template).map((t) => ({ task: t[lang], pct: 0, remarks: '' }))

const clampPct = (n: unknown) => Math.min(100, Math.max(0, Math.round(Number(n) || 0)))

/** undefined/'' → seeded defaults; '[]' (user deleted all rows) stays empty. */
export function parseProgress(raw: string | undefined, lang: Lang): ProgressRow[] {
  if (raw === undefined || raw === '') return defaultProgressRows(lang)
  try {
    const a = JSON.parse(raw)
    if (!Array.isArray(a)) return defaultProgressRows(lang)
    return a.map((r) => ({ task: String(r?.task ?? ''), pct: clampPct(r?.pct), remarks: String(r?.remarks ?? '') }))
  } catch { return defaultProgressRows(lang) }
}

export const coopName = (lang: Lang, n: number) => (lang === 'he' ? `לול ${n}` : `Coop ${n}`)

// Stored rows keep the task name in whatever language the entry was created in.
// For read-only display, map known standard names to the viewer's language;
// custom (user-typed) tasks — and any legacy name, which is history and must not be
// relabeled under a current category — pass through untouched. (The traffic-light
// computation does its own legacy→category mapping in SQL; this is display only.)
export function taskLabel(task: string, lang: Lang): string {
  const s = String(task ?? '').trim()
  const hit = DEFAULT_TASKS.find((t) => t.he === s || t.en === s)
    ?? BD_TASKS.find((t) => t.he === s || t.en === s)
  if (hit) return hit[lang]
  return task
}

/** "לול 3" ↔ "Coop 3" for display; custom coop names pass through. */
export function coopLabel(name: string, lang: Lang): string {
  const m = String(name ?? '').trim().match(/^(?:לול|Coop)\s*(\d+)$/i)
  return m ? coopName(lang, Number(m[1])) : name
}

export const defaultBdRows = (lang: Lang): ProgressRow[] =>
  BD_TASKS.map((t) => ({ task: t[lang], pct: 0, remarks: '' }))

export const defaultCoop = (lang: Lang, n = 1, template?: WbsTemplate[]): CoopReport =>
  ({ name: coopName(lang, n), pct: 0, rows: defaultProgressRows(lang, template), bd: defaultBdRows(lang) })

/** BD sub-form is worth showing in reports only once something was filled in. */
export const bdActive = (bd: ProgressRow[]): boolean =>
  bd.some((r) => r.pct > 0 || r.remarks.trim() !== '')

/**
 * Overall coop percent — the mean of the entered tasks, never a hand-typed number.
 * The BD sub-form joins the pool only once something was filled there, so an
 * untouched all-zero BD table does not drag a structure-only report down.
 */
export function computedPct(rows: ProgressRow[], bd: ProgressRow[]): number {
  const pool = bdActive(bd) ? [...rows, ...bd] : rows
  if (!pool.length) return 0
  return Math.round(pool.reduce((s, r) => s + r.pct, 0) / pool.length)
}

const normRow = (r: unknown): ProgressRow => {
  const o = r as Record<string, unknown> | null
  return { task: String(o?.task ?? ''), pct: clampPct(o?.pct), remarks: String(o?.remarks ?? '') }
}

/**
 * Per-coop progress reports. Prefers COOPS_KEY; entries written before the
 * multi-coop format fall back to the legacy flat keys and render as one coop.
 * Returns [] when the entry has no progress data at all.
 */
export function parseCoops(values: Record<string, string | undefined>, lang: Lang): CoopReport[] {
  const raw = values[COOPS_KEY]
  if (raw !== undefined && raw !== '') {
    try {
      const a = JSON.parse(raw)
      if (Array.isArray(a)) {
        // normalize standard task/coop names to the requested language — rows
        // are stored in whatever language the entry was created in
        const langRow = (r: ProgressRow): ProgressRow => ({ ...r, task: taskLabel(r.task, lang) })
        return a.map((c, i) => {
          const o = c as Record<string, unknown> | null
          const rows = Array.isArray(o?.rows) ? (o.rows as unknown[]).map(normRow).map(langRow) : []
          const bd = Array.isArray(o?.bd) ? (o.bd as unknown[]).map(normRow).map(langRow) : []
          return {
            name: coopLabel(String(o?.name ?? '') || coopName(lang, i + 1), lang),
            // derived from the tasks whenever any exist — a stored hand-typed total
            // (entries saved before the total became computed) is deliberately ignored
            pct: rows.length || bdActive(bd) ? computedPct(rows, bd) : clampPct(o?.pct),
            rows,
            bd,
          }
        })
      }
    } catch { /* fall through to legacy */ }
  }
  const legacyRows = values[PROGRESS_KEY]
  const legacyPct = String(values[HOUSE_PCT_KEY] ?? '').trim()
  if ((legacyRows === undefined || legacyRows === '') && !legacyPct) return []
  return [{
    name: coopName(lang, 1),
    pct: clampPct(legacyPct),
    rows: parseProgress(legacyRows, lang).map((r) => ({ ...r, task: taskLabel(r.task, lang) })),
    bd: [],
  }]
}

/** One task across every coop: cells[i] belongs to coops[i]; null = that coop has no such task. */
export interface CoopMatrixRow { task: string; cells: (ProgressRow | null)[] }

/**
 * Pivot one section of the per-coop reports (structure rows or the BD sub-form) into
 * task rows × coop columns, for the side-by-side view. Tasks keep first-seen order.
 * A task name repeated inside one coop gets its own row per occurrence, so a duplicate
 * is shown rather than silently overwritten by the last one.
 */
export function coopMatrix(coops: CoopReport[], section: 'rows' | 'bd'): CoopMatrixRow[] {
  const out: CoopMatrixRow[] = []
  const index = new Map<string, number>()
  coops.forEach((c, ci) => {
    const seen = new Map<string, number>()
    for (const r of c[section]) {
      const task = r.task.trim()
      const nth = seen.get(task) ?? 0
      seen.set(task, nth + 1)
      const key = `${nth}\u0000${task}`
      let at = index.get(key)
      if (at === undefined) {
        at = out.length
        index.set(key, at)
        out.push({ task, cells: coops.map(() => null) })
      }
      out[at].cells[ci] = r
    }
  })
  return out
}

export function parseMissing(raw: string | undefined): MissingRow[] {
  if (!raw) return []
  try {
    const a = JSON.parse(raw)
    if (!Array.isArray(a)) return []
    return a.map((r) => ({
      code: String(r?.code ?? ''), desc: String(r?.desc ?? ''),
      amount: String(r?.amount ?? ''), reason: String(r?.reason ?? ''),
    }))
  } catch { return [] }
}

export const reasonLabel = (id: string, lang: Lang): string =>
  MISSING_REASONS.find((r) => r.id === id)?.[lang] ?? ''

/** Rows worth showing in reports (missing-material rows the user actually filled). */
export const filledMissing = (rows: MissingRow[]): MissingRow[] =>
  rows.filter((r) => (r.code + r.desc + r.amount).trim() || r.reason)

// ── Editing through the side-by-side matrix ─────────────────────────────────
// The form edits the same task × coop grid the detail page shows. A matrix row
// points at the coops' own row objects (from coopMatrix on this render's coops),
// so edits find their target by identity and every coop keeps its own list.

/** Change one cell. A coop that lacks the task gets it appended. */
export function setMatrixCell(coops: CoopReport[], section: 'rows' | 'bd', row: CoopMatrixRow, ci: number, patch: Partial<ProgressRow>): CoopReport[] {
  const cell = row.cells[ci]
  return coops.map((c, k) => {
    if (k !== ci) return c
    const list = cell
      ? c[section].map((r) => (r === cell ? { ...r, ...patch } : r))
      : [...c[section], { task: row.task, pct: 0, remarks: '', ...patch }]
    const next = { ...c, [section]: list }
    return { ...next, pct: computedPct(next.rows, next.bd) }
  })
}

/** Rename a task in every coop that has it. */
export function renameMatrixTask(coops: CoopReport[], section: 'rows' | 'bd', row: CoopMatrixRow, task: string): CoopReport[] {
  const hit = new Set(row.cells.filter((c): c is ProgressRow => !!c))
  return coops.map((c) => ({ ...c, [section]: c[section].map((r) => (hit.has(r) ? { ...r, task } : r)) }))
}

/** Remove a task from every coop. */
export function removeMatrixTask(coops: CoopReport[], section: 'rows' | 'bd', row: CoopMatrixRow): CoopReport[] {
  const hit = new Set(row.cells.filter((c): c is ProgressRow => !!c))
  return coops.map((c) => {
    const next = { ...c, [section]: c[section].filter((r) => !hit.has(r)) }
    return { ...next, pct: computedPct(next.rows, next.bd) }
  })
}

/** Add an empty task row to every coop. */
export const addMatrixTask = (coops: CoopReport[], section: 'rows' | 'bd'): CoopReport[] =>
  coops.map((c) => ({ ...c, [section]: [...c[section], { task: '', pct: 0, remarks: '' }] }))

/** Rows of a list that has standard tasks missing, put back in their standard place. A
 *  task counts as present under either language's name; existing rows keep their values
 *  and custom rows stay where they were. */
function withStandard(rows: ProgressRow[], std: { he: string; en: string }[], lang: Lang): ProgressRow[] {
  const has = (t: { he: string; en: string }) => rows.some((r) => r.task.trim() === t.he || r.task.trim() === t.en)
  const out = [...rows]
  std.forEach((t, k) => {
    if (has(t)) return
    // after the nearest earlier standard task that is present, else at the top
    let at = 0
    for (let j = k - 1; j >= 0; j--) {
      const prev = std[j]
      const i = out.findIndex((r) => r.task.trim() === prev.he || r.task.trim() === prev.en)
      if (i >= 0) { at = i + 1; break }
    }
    out.splice(at, 0, { task: t[lang], pct: 0, remarks: '' })
  })
  return out
}

/** True when any coop lacks one of the standard task or ציוד BD rows (e.g. the user deleted it). */
export function missingStandardTasks(coops: CoopReport[], template?: WbsTemplate[]): boolean {
  const std = templateRows(template)
  const lacks = (rows: ProgressRow[], list: { he: string; en: string }[]) =>
    list.some((t) => !rows.some((r) => r.task.trim() === t.he || r.task.trim() === t.en))
  return coops.some((c) => lacks(c.rows, std) || (c.bd.length > 0 && lacks(c.bd, BD_TASKS)))
}

/** Put deleted standard rows back into every coop at 0%. Deleting a row only drops it from
 *  the report at hand; a new report, or this restore, brings it back. An empty BD list was
 *  never opened and is seeded on first open, so it is left alone. */
export function restoreStandardTasks(coops: CoopReport[], lang: Lang, template?: WbsTemplate[]): CoopReport[] {
  const std = templateRows(template)
  return coops.map((c) => {
    const rows = withStandard(c.rows, std, lang)
    const bd = c.bd.length ? withStandard(c.bd, BD_TASKS, lang) : c.bd
    return { ...c, rows, bd, pct: computedPct(rows, bd) }
  })
}
