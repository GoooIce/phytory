import type { NegativeSummary } from '../lib/figures/forest.ts';

/**
 * The negative panel is not an empty state. It keeps failed and unresolved
 * candidates visible with their counts, the searched scope, and the missing
 * statistics that prevented a verdict.
 */
export function NegativePanel({
  summary,
  compact = false,
}: {
  summary: NegativeSummary;
  compact?: boolean;
}) {
  const { rows, dropped, verify, unrecorded, searched, missing } = summary;
  return (
    <div
      className={`wb-figure-negative${compact ? ' is-compact' : ''}`}
      data-figure-negative=""
      data-figure-negative-dropped={dropped}
      data-figure-negative-verify={verify}
      data-figure-decision-unrecorded={unrecorded}
    >
      <div className="wb-figure-negative-head">
        <strong>{unrecorded ? '图中记录的判定' : '阴性 / 未复现'}</strong>
        <span>{dropped} 未通过</span>
        <span>{verify} 待验证</span>
        {unrecorded > 0 && <span>{unrecorded} 判定未记录</span>}
      </div>
      {rows.length === 0 ? (
        <div className="wb-figure-negative-empty">
          {unrecorded ? '未记录判定的行仅展示其统计量。' : '图示范围内没有未通过或待验证的候选。'}
          {searched ? null : ' 搜索范围未记录。'}
        </div>
      ) : (
        <ul className="wb-figure-negative-list">
          {rows.map((row) => (
            <li key={row.id} data-figure-negative-row={row.id}>
              <span className="wb-figure-negative-name">{row.candidate}</span>
              <span className={`wb-figure-negative-tone is-${row.decision}`}>
                {row.decision === 'drop' ? '未通过' : '待验证'}
              </span>
              <span className="wb-figure-negative-detail">
                effect {row.effect === null ? 'not_recorded' : String(Number(row.effect.toPrecision(3)))}
                {row.ciLow === null || row.ciHigh === null
                  ? ' · CI not_recorded'
                  : ` · CI ${String(Number(row.ciLow.toPrecision(3)))}–${String(Number(row.ciHigh.toPrecision(3)))}`}
                {row.n === null ? ' · n not_recorded' : ` · n ${row.n}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {searched ? <div className="wb-figure-negative-searched">搜索范围：{searched}</div> : null}
      {missing.length > 0 ? (
        <div className="wb-figure-negative-missing">
          缺失：{missing.join('、')}；缺失不是阴性。
        </div>
      ) : null}
    </div>
  );
}
