import { CSSProperties, Fragment, ReactNode, useRef, useState } from 'react'
import { Button } from './ui'
import { useI18n } from '../i18n'
import { CoopReport, MISSING_REASONS, missingStandardTasks, restoreStandardTasks, MissingRow, addMatrixTask, computedPct, coopMatrix, defaultBdRows, defaultCoop, removeMatrixTask, renameMatrixTask, setMatrixCell } from '../lib/reportTables'
import { useDialog } from '../lib/useDialog'
import { useMediaQuery } from '../lib/useMediaQuery'
import type { WbsTemplate } from '../traffic/wbs'

/** 0–100 slider rendered as a filled bar; big thumb on touch, slim bar on desktop. */
export function PctSlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="pct">
      <input
        type="range" className="pct__range" min={0} max={100} step={5} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ '--p': `${value}%` } as CSSProperties}
        aria-valuetext={`${value}%`}
      />
      <span className="pct__num">{value}%</span>
    </div>
  )
}

/** One section (task rows or the ציוד BD list) as a task × coop grid: a row per task,
    a column per coop, slider + remarks in each cell — the same layout the entry page
    shows, so the foreman fills in what readers will see. */
function CoopMatrixEditor({ coops, onChange, section, heads, injectAfter, injected, cols }: {
  coops: CoopReport[]; onChange: (c: CoopReport[]) => void; section: 'rows' | 'bd'
  /** Which coop columns to show (indices into coops). Phones show one at a time. */
  cols?: number[]
  /** Column headers: editable coop name + remove (main grid) or plain names (BD panel). */
  heads: (c: CoopReport, i: number) => ReactNode
  /** Extra fixed row (the ציוד BD launcher) rendered after this task row. */
  injectAfter?: number; injected?: ReactNode
}) {
  const { t } = useI18n()
  const rows = coopMatrix(coops, section)
  const shown = cols ?? coops.map((_, i) => i)
  return (
    <div className={`cmx-edit${cols ? ' cmx-edit--one' : ''}`}>
      <div className="cmx-scroll">
        <table className="cmx cmx--edit">
          <thead>
            <tr>
              <th scope="col" className="cmx__task">{t('col_task')}</th>
              {shown.map((ci) => <th scope="col" key={ci}>{heads(coops[ci], ci)}</th>)}
            </tr>
          </thead>
          <tbody>
            {section === 'rows' && (
              <tr className="cmx__total">
                <th scope="row" className="cmx__task">{t('house_pct')}</th>
                {shown.map((ci) => <td key={ci}><b dir="ltr">{computedPct(coops[ci].rows, coops[ci].bd)}%</b></td>)}
              </tr>
            )}
            {rows.length === 0 && injected}
            {rows.map((r, i) => (
              <Fragment key={i}>
                <tr>
                  <th scope="row" className="cmx__task">
                    <div className="cmx__taskedit">
                      <textarea className="input cmx__taskinput" rows={2} value={r.task} placeholder={t('col_task')} aria-label={t('col_task')}
                        onChange={(e) => onChange(renameMatrixTask(coops, section, r, e.target.value))} />
                      <button type="button" className="rtable__del" title={t('remove')} aria-label={t('remove')}
                        onClick={() => onChange(removeMatrixTask(coops, section, r))}>✕</button>
                    </div>
                  </th>
                  {shown.map((ci) => { const cell = r.cells[ci]; return (
                    <td key={ci}>
                      <PctSlider value={cell?.pct ?? 0}
                        onChange={(v) => onChange(setMatrixCell(coops, section, r, ci, { pct: v }))} />
                      <input className="input cmx__reminput" value={cell?.remarks ?? ''} placeholder={t('col_remarks')}
                        aria-label={t('col_remarks')}
                        onChange={(e) => onChange(setMatrixCell(coops, section, r, ci, { remarks: e.target.value }))} />
                    </td>
                  ) })}
                </tr>
                {i === (injectAfter ?? -2) && injected}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <div className="rtable__foot">
        <Button variant="ghost" type="button" onClick={() => onChange(addMatrixTask(coops, section))}>
          ＋ {t('add_row')}
        </Button>
      </div>
    </div>
  )
}

/** Progress report for every coop in one grid — a column per coop (לול). The ציוד BD
    list opens in a panel holding the same grid. */
export function CoopReports({ coops, onChange, template }: { coops: CoopReport[]; onChange: (c: CoopReport[]) => void; template?: WbsTemplate[] }) {
  const { t, lang } = useI18n()
  const [bdOpen, setBdOpen] = useState(false)
  // A phone has room for one coop column with a usable slider; side-by-side columns made the
  // grid scroll sideways and read as "cut off". Phones pick the coop from tabs instead.
  const phone = useMediaQuery('(max-width: 720px)')
  const [sel, setSel] = useState(0)
  const cur = Math.min(sel, Math.max(coops.length - 1, 0))
  const cols = phone && coops.length > 0 ? [cur] : undefined
  // This panel is rendered inline by the table rather than as its own component, so the hook
  // has to be told when it is actually on screen.
  const panel = useRef<HTMLDivElement>(null)
  useDialog(panel, () => setBdOpen(false), bdOpen)
  const rename = (i: number, name: string) => onChange(coops.map((c, k) => (k === i ? { ...c, name } : c)))
  const remove = (i: number) => {
    if (!window.confirm(`${t('confirm_remove_coop')}\n\n${coops[i].name}`)) return
    onChange(coops.filter((_, k) => k !== i))
    if (cur >= i && cur > 0) setSel(cur - 1)
  }
  const openBd = () => {
    // older drafts stored coops without a bd table — seed it on first open
    if (coops.some((c) => c.bd.length === 0)) onChange(coops.map((c) => (c.bd.length ? c : { ...c, bd: defaultBdRows(lang) })))
    setBdOpen(true)
  }
  // The BD launcher sits between "חשמל ובקרה" and "גמרים ומסירה"; if the user
  // renamed/removed those rows it falls back to the end of the table.
  const matrix = coopMatrix(coops, 'rows')
  const elec = matrix.findIndex((r) => r.task.includes('חשמל') || r.task.includes('Electrical'))
  const bdSlot = elec >= 0 ? elec : matrix.length - 1
  const bdAvg = (c: CoopReport) =>
    c.bd.length ? Math.round(c.bd.reduce((s, r) => s + r.pct, 0) / c.bd.length) : 0

  return (
    <div className="coops">
      {cols && coops.length > 1 && (
        <div className="coop-tabs coop-tabs--edit" role="tablist" aria-label={t('coop_name')}>
          {coops.map((c, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === cur}
              className={`coop-tab${i === cur ? ' on' : ''}`} onClick={() => setSel(i)}>
              {c.name || `#${i + 1}`}
            </button>
          ))}
        </div>
      )}
      {coops.length > 0 && (
        <CoopMatrixEditor coops={coops} onChange={onChange} section="rows" cols={cols}
          heads={(c, i) => (
            <div className="cmx__head">
              <input className="input cmx__name" value={c.name} aria-label={t('coop_name')}
                onChange={(e) => rename(i, e.target.value)} />
              <button type="button" className="rtable__del" title={t('remove')} aria-label={t('remove')}
                onClick={() => remove(i)}>✕</button>
            </div>
          )}
          injectAfter={bdSlot}
          injected={
            <tr className="cmx__bd">
              <th scope="row" className="cmx__task">
                <span className="rtable__bdlabel">{t('bd_field')}</span>
                <Button variant="ghost" type="button" onClick={openBd}>📋 {t('bd_open')}</Button>
              </th>
              {(cols ?? coops.map((_, k) => k)).map((ci) => { const c = coops[ci]; return (
                <td key={ci}>
                  <span className="vbar"><span className="vbar__track"><span className="vbar__fill" style={{ width: `${bdAvg(c)}%` }} /></span><b dir="ltr">{bdAvg(c)}%</b></span>
                </td>
              ) })}
            </tr>
          }
        />
      )}
      <Button variant="ghost" type="button"
        onClick={() => { onChange([...coops, defaultCoop(lang, coops.length + 1, template)]); setSel(coops.length) }}>
        ＋ {t('add_coop')}
      </Button>
      {/* Deleting a row only drops it from this report; it can always come back. */}
      {coops.length > 0 && missingStandardTasks(coops, template) && (
        <Button variant="ghost" type="button" onClick={() => onChange(restoreStandardTasks(coops, lang, template))}>
          {t('restore_rows')}
        </Button>
      )}

      {bdOpen && coops.length > 0 && (
        <div className="modal-backdrop" onClick={() => setBdOpen(false)}>
          <div className="modal bd-modal" ref={panel} role="dialog" aria-modal="true" aria-label={t('bd_field')} tabIndex={-1}
            onClick={(e) => e.stopPropagation()} dir={lang === 'he' ? 'rtl' : 'ltr'}>
            <h3 className="bd-modal__title">{t('bd_field')}</h3>
            <CoopMatrixEditor coops={coops} onChange={onChange} section="bd" heads={(c) => c.name} cols={cols} />
            <div className="bd-modal__foot">
              <Button variant="primary" type="button" onClick={() => setBdOpen(false)}>{t('done')}</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function MissingTable({ rows, onChange }: { rows: MissingRow[]; onChange: (r: MissingRow[]) => void }) {
  const { t, lang } = useI18n()
  const upd = (i: number, patch: Partial<MissingRow>) =>
    onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)))
  return (
    <div className="rtable">
      {rows.length > 0 && (
        <div className="rtable__head rtable__row--missing">
          <span>{t('col_code')}</span><span>{t('col_desc')}</span><span>{t('col_amount')}</span><span>{t('col_reason')}</span><span />
        </div>
      )}
      {rows.map((r, i) => (
        <div key={i} className="rtable__row rtable__row--missing">
          <input className="input" value={r.code} placeholder={t('col_code')}
            onChange={(e) => upd(i, { code: e.target.value })} />
          <input className="input" value={r.desc} placeholder={t('col_desc')}
            onChange={(e) => upd(i, { desc: e.target.value })} />
          <input className="input" type="number" inputMode="numeric" value={r.amount} placeholder={t('col_amount')}
            onChange={(e) => upd(i, { amount: e.target.value })} />
          <select className="input" value={r.reason}
            onChange={(e) => upd(i, { reason: e.target.value })}>
            <option value="">—</option>
            {MISSING_REASONS.map((o) => <option key={o.id} value={o.id}>{o.id} — {o[lang]}</option>)}
          </select>
          <button type="button" className="rtable__del" title={t('remove')}
            onClick={() => onChange(rows.filter((_, k) => k !== i))}>✕</button>
        </div>
      ))}
      <div className="rtable__foot">
        <Button variant="ghost" type="button" onClick={() => onChange([...rows, { code: '', desc: '', amount: '', reason: '' }])}>
          ＋ {t('add_row')}
        </Button>
      </div>
    </div>
  )
}
