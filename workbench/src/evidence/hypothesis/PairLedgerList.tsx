// Ticket 02: the pair-first hypothesis ledger list.
//
// One row is one `(src,dst)` pair. A duplicate pair folds into a single row
// that expands to its children, each keeping its own floor, status pill and
// condition chip. There is no silent canonical pick: a one-child row opens its
// child, a folded row only expands, and every child has an explicit open
// button. Read-only: nothing here writes the registry or the server.

import { useEffect, useState } from 'react';
import {
  HYPOTHESIS_STATUS_SHAPE,
  hypothesisStatus,
  itemQStatus,
  verificationQuestion,
  type HypothesisListItem,
  type HypothesisStatus,
  type QStatus,
} from '../../lib/hypothesis/ledger.ts';
import {
  childHiddenByFilter,
  conditionShape,
  pairBadge,
  shapeToken,
  statusLimit,
  type ConditionShape,
  type PairRow,
} from '../../lib/hypothesis/facts.ts';

/**
 * A status pill. Ticket 03: a `supported`/`refuted` pill whose q is not
 * recorded carries the limit in the word itself and drops the success colour.
 * Omitting `qStatus` means "no q context" (e.g. a revision's derived status).
 */
export function StatusPill({
  status,
  error,
  qStatus,
}: {
  status: string | null | undefined;
  error?: string | null;
  qStatus?: QStatus | null;
}) {
  const value = hypothesisStatus({ status, status_error: error ?? null });
  const limit = statusLimit(value, qStatus);
  return (
    <span
      className="wb-hyp-status"
      data-hypothesis-status={value}
      data-hypothesis-status-shape={HYPOTHESIS_STATUS_SHAPE[value]}
      data-hypothesis-q-status={qStatus ?? undefined}
      data-hypothesis-status-limited={limit.limited ? 'true' : 'false'}
    >
      <span aria-hidden="true">{HYPOTHESIS_STATUS_SHAPE[value]}</span>
      {limit.text}
    </span>
  );
}

/** `text` for a value that may be absent: an empty string reads not_recorded. */
export function formatText(value: string | null | undefined): string {
  return typeof value === 'string' && value !== '' ? value : 'not_recorded';
}

/** A recorded number, or not_recorded; never 0 for an absent value. */
export function formatNumber(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : 'not_recorded';
}

/** `r2`, or `r not_recorded`. */
export function formatRevision(item: HypothesisListItem): string {
  const value = item.current_revision;
  return typeof value === 'number' && Number.isFinite(value) ? `r${value}` : 'r not_recorded';
}

/**
 * The condition as a shape: solid level, hatched response difference, hollow
 * missing. Exported because the package view renders the same chip from the
 * same vocabulary; there is one chip renderer, not two.
 */
export function ConditionChip({ shape }: { shape: ConditionShape }) {
  const token = shapeToken(shape);
  return (
    <span
      className={`wb-cond-chip${token === 'hatched' ? ' is-hatched' : ''}${token === 'hollow' ? ' is-hollow' : ''}`}
      data-condition-shape={shape.kind}
      data-shape={token}
    >
      {shape.label}
    </span>
  );
}

function Pick({ item, picked, onToggle }: { item: HypothesisListItem; picked: string[]; onToggle: (id: string) => void }) {
  const usable = verificationQuestion(item) !== null;
  return (
    <input
      type="checkbox"
      checked={picked.includes(item.hypothesis_id)}
      disabled={!usable}
      title={usable ? '选中后可以加入画布' : '缺少 pair 或 condition，无法组成验证问题'}
      aria-label={`选择假设 ${item.hypothesis_id}`}
      data-hypothesis-pick={item.hypothesis_id}
      onClick={(event) => event.stopPropagation()}
      onChange={() => onToggle(item.hypothesis_id)}
    />
  );
}

/** One child of a folded row: its own floor, status, condition and open action. */
function PairChild({
  item,
  hidden,
  picked,
  onTogglePick,
  onOpen,
}: {
  item: HypothesisListItem;
  hidden: boolean;
  picked: string[];
  onTogglePick: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <div
      className={`wb-pair-child${hidden ? ' is-filtered' : ''}`}
      data-pair-child={item.hypothesis_id}
      data-hypothesis-row={item.hypothesis_id}
      data-hypothesis-status-value={hypothesisStatus(item)}
      data-hypothesis-filtered={hidden ? 'true' : 'false'}
    >
      <Pick item={item} picked={picked} onToggle={onTogglePick} />
      <span className="wb-pair-child-id" data-pair-child-id="">{item.hypothesis_id} · {formatRevision(item)}</span>
      <StatusPill status={item.status} error={item.status_error} qStatus={itemQStatus(item)} />
      <ConditionChip shape={conditionShape(item.condition)} />
      <span className="wb-pair-child-num" data-pair-child-floor="">floor {formatNumber(item.floor)}</span>
      <span className="wb-pair-child-num" data-pair-child-min-n="">min_n {formatNumber(item.min_n)}</span>
      <span className="wb-pair-child-task" data-pair-child-task="">{formatText(item.primary_task)}</span>
      {hidden ? <span className="wb-pair-child-filtered" data-hypothesis-filtered-note="">未命中当前筛选</span> : null}
      <button
        type="button"
        className="wb-toolbar-btn wb-pair-child-open"
        data-hypothesis-open={item.hypothesis_id}
        onClick={() => onOpen(item.hypothesis_id)}
      >
        打开 {item.hypothesis_id} {formatRevision(item)}
      </button>
    </div>
  );
}

export interface PairLedgerListProps {
  /** Already folded and sorted by the route's one visible sort key. */
  rows: PairRow[];
  /** Active status filter; empty means no filter. */
  activeStatuses: Set<HypothesisStatus>;
  picked: string[];
  onTogglePick: (id: string) => void;
  onOpen: (id: string) => void;
}

export function PairLedgerList({
  rows,
  activeStatuses,
  picked,
  onTogglePick,
  onOpen,
}: PairLedgerListProps) {
  const [expanded, setExpanded] = useState<string[]>([]);

  // A collapsed expansion must not keep a row that vanished from the page.
  useEffect(() => {
    setExpanded((current) => {
      const next = current.filter((key) => rows.some((row) => row.key === key));
      return next.length === current.length ? current : next;
    });
  }, [rows]);

  const toggle = (key: string) => {
    setExpanded((current) => (current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]));
  };

  // The one silent-pick rule: a single child opens; a fold only expands.
  const activate = (row: PairRow) => {
    if (row.hypotheses.length === 1) onOpen(row.hypotheses[0].hypothesis_id);
    else toggle(row.key);
  };

  return (
    <div className="wb-pair" data-pair-root="">
      <p className="wb-pair-hint" data-pair-hint="">
        一行一个配对；同名配对折叠，展开后每条假设各自保留 floor、状态与 condition。折叠行不会替你挑一条。
      </p>

      <div className="wb-pair-list" data-pair-list="">
        {rows.map((row) => {
          const folded = row.hypotheses.length > 1;
          const single = row.hypotheses[0];
          const open = expanded.includes(row.key);
          const badge = pairBadge(row);
          return (
            <div className="wb-pair-item" key={row.key} data-pair-item={row.key}>
              <div
                className={`wb-pair-row${folded ? ' is-folded' : ''}${open ? ' is-open' : ''}`}
                role={folded ? 'button' : undefined}
                tabIndex={0}
                aria-expanded={folded ? open : undefined}
                data-pair-row={row.key}
                data-pair-row-folded={folded ? 'true' : 'false'}
                data-pair-row-expanded={open ? 'true' : 'false'}
                data-pair-row-children={row.hypotheses.length}
                data-pair-row-shapes={row.shapes.map((shape) => shape.kind).join(',')}
                data-hypothesis-row={folded ? undefined : single.hypothesis_id}
                data-hypothesis-status-value={folded ? undefined : hypothesisStatus(single)}
                onClick={() => activate(row)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  if (event.target !== event.currentTarget) return;
                  event.preventDefault();
                  activate(row);
                }}
              >
                <div className="wb-pair-cell wb-pair-cell--pair" data-pair-endpoints="">
                  <span className="wb-pair-endpoint" data-pair-src="">
                    {formatText(row.src?.label)}（{formatText(row.src?.type)}:{formatText(row.src?.id)}）
                  </span>
                  <span className="wb-pair-arrow" aria-hidden="true">→</span>
                  <span className="wb-pair-endpoint" data-pair-dst="">
                    {formatText(row.dst?.label)}（{formatText(row.dst?.type)}:{formatText(row.dst?.id)}）
                  </span>
                </div>

                <div className="wb-pair-cell wb-pair-cell--badge">
                  {badge === null ? null : <span className="wb-pair-badge" data-pair-badge="">{badge}</span>}
                  {folded ? (
                    <span className="wb-pair-fold" data-pair-fold={open ? 'expanded' : 'collapsed'}>
                      {open ? '收起' : '展开'}
                    </span>
                  ) : null}
                </div>

                <div className="wb-pair-cell wb-pair-cell--cond" data-pair-conditions="">
                  {row.shapes.map((shape) => <ConditionChip key={shape.kind} shape={shape} />)}
                </div>

                <div className="wb-pair-cell wb-pair-cell--status" data-pair-statuses="">
                  {row.hypotheses.map((child) => (
                    <StatusPill
                      key={child.hypothesis_id}
                      status={child.status}
                      error={child.status_error}
                      qStatus={itemQStatus(child)}
                    />
                  ))}
                </div>

                <div className="wb-pair-cell wb-pair-cell--facts">
                  <span className="wb-pair-child-num" data-pair-floor="">
                    floor {row.floors.length === 0 ? 'not_recorded' : row.floors.join(' / ')}
                  </span>
                  {folded ? null : <span className="wb-pair-child-task" data-pair-task="">{formatText(single.primary_task)}</span>}
                  {folded ? null : <span className="wb-pair-child-num" data-pair-revision="">{formatRevision(single)}</span>}
                  {folded ? null : <Pick item={single} picked={picked} onToggle={onTogglePick} />}
                </div>
              </div>

              {folded && open ? (
                <div className="wb-pair-children" data-pair-children={row.key}>
                  {row.hypotheses.map((child) => (
                    <PairChild
                      key={child.hypothesis_id}
                      item={child}
                      hidden={childHiddenByFilter(child, activeStatuses)}
                      picked={picked}
                      onTogglePick={onTogglePick}
                      onOpen={onOpen}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
