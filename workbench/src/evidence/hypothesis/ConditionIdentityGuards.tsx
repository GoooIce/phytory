// Ticket 05: the metabolite identity gate of one package axis.
//
// A gene may only be added once the axis metabolite's identity is confirmed:
// the registry `classified` flag (from the detail projection), a locally
// recorded MS2 and a locally recorded standard. The gate is blocked until all
// three are confirmed, and it names every unresolved check. Recording MS2 /
// standard writes one local record (`genieyumi.identity.v1:<entityId>`) and
// nothing else: no registry, server or policy write, and no POST.
//
// The metabolite table's external annotations live in a collapsed note. They
// are context only — never evidence, never a sort key, never an export field.

import { useMemo, useState, type FormEvent } from 'react';
import type { PackageCandidateGroup } from '../../lib/package/candidates.ts';
import {
  IDENTITY_ROWS,
  IDENTITY_STATE_TEXT,
  identityStorageState,
  localIdentityRecord,
  readLocalIdentity,
  writeLocalIdentity,
  type IdentityFacts,
  type IdentityRecordState,
  type LocalIdentity,
} from '../../lib/hypothesis/identity.ts';
import type { PackageStorage } from '../../lib/package/record.ts';

function stateToken(value: IdentityRecordState): 'recorded' | 'absent' | 'not_recorded' {
  return value === 'recorded' || value === 'absent' ? value : 'not_recorded';
}

export interface ConditionIdentityGuardsProps {
  group: PackageCandidateGroup;
  facts: IdentityFacts;
  /** The axis's local record, or null when nothing was recorded yet. */
  local: LocalIdentity | null;
  /** `window.localStorage`, or null when the browser denies it. */
  storage: PackageStorage | null;
  /** Called after a save attempt so the view re-reads the gate. */
  onSaved: () => void;
}

export function ConditionIdentityGuards({
  group,
  facts,
  local,
  storage,
  onSaved,
}: ConditionIdentityGuardsProps) {
  const storageState = useMemo(
    () => identityStorageState(storage, group.metaboliteId),
    [storage, group.metaboliteId],
  );
  const [ms2, setMs2] = useState<IdentityRecordState>(stateToken(local?.ms2 ?? 'not_recorded'));
  const [standard, setStandard] = useState<IdentityRecordState>(stateToken(local?.standard ?? 'not_recorded'));
  const [operator, setOperator] = useState(local?.operator ?? '');
  const [note, setNote] = useState(local?.note ?? '');
  const [issues, setIssues] = useState<string[]>([]);

  const ms2Name = `identity-ms2-${group.metaboliteId}`;
  const standardName = `identity-standard-${group.metaboliteId}`;

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (storageState !== 'ok') {
      setIssues(['storage_unavailable · 本地存储不可写，identity 没有保存']);
      return;
    }
    const record = localIdentityRecord({
      entityId: group.metaboliteId,
      ms2,
      standard,
      operator,
      note,
    });
    writeLocalIdentity(storage, record);
    // The gate only trusts what was actually persisted, so a denied write
    // leaves it blocked instead of confirming in memory.
    const stored = readLocalIdentity(storage, group.metaboliteId);
    const persisted = stored !== null
      && stored.ms2 === record.ms2
      && stored.standard === record.standard;
    setIssues(persisted ? [] : ['storage_unavailable · 本地存储不可写，identity 没有保存']);
    onSaved();
  };

  return (
    <section
      className="wb-identity"
      data-identity={group.metaboliteId}
      data-identity-gate={facts.blocked ? 'blocked' : 'confirmed'}
    >
      <header className="wb-identity-head">
        <span className="wb-identity-title">identity 门</span>
        <span className="wb-identity-entity" data-identity-entity="">
          {facts.entityType === null
            ? '这对基因–代谢物没有 metabolite 一侧（identity not_recorded）'
            : `${facts.entityType} ${facts.entityId ?? 'not_recorded'}`}
        </span>
        <span className="wb-identity-label">{facts.label ?? 'label not_recorded'}</span>
        <span className="wb-identity-gate-state" data-identity-gate-state={facts.blocked ? 'blocked' : 'confirmed'}>
          {facts.blocked ? 'identity 未确认 · 不能加入基因' : 'identity 已确认 · 可以加入基因'}
        </span>
      </header>

      <p className="wb-identity-note">
        classified 来自 registry 的 metabolite 表；MS2 与标准品只来自本地记录。三项都确认前，这个轴的基因不能加入。
      </p>

      <div className="wb-identity-rows">
        {IDENTITY_ROWS.map((row) => (
          <div className="wb-identity-row" key={row.key} data-identity-row={row.key} data-identity-state={facts[row.key]}>
            <span className="wb-identity-row-key">{row.label}</span>
            <span className="wb-identity-row-state" data-identity-state-text={facts[row.key]}>
              {IDENTITY_STATE_TEXT[facts[row.key]]}
            </span>
          </div>
        ))}
      </div>

      <ul className="wb-identity-missing" data-identity-missing={facts.missing.length}>
        {facts.missing.map((item) => (
          <li key={item} data-identity-missing-item={item}>{item}</li>
        ))}
      </ul>

      <form className="wb-identity-form" data-identity-form="" onSubmit={save}>
        <fieldset className="wb-identity-fieldset">
          <legend>MS2</legend>
          <label className="wb-identity-radio">
            <input
              type="radio"
              name={ms2Name}
              data-identity-ms2="recorded"
              checked={ms2 === 'recorded'}
              onChange={() => setMs2('recorded')}
            />
            <span>recorded</span>
          </label>
          <label className="wb-identity-radio">
            <input
              type="radio"
              name={ms2Name}
              data-identity-ms2="absent"
              checked={ms2 === 'absent'}
              onChange={() => setMs2('absent')}
            />
            <span>absent</span>
          </label>
          <span className="wb-identity-form-state" data-identity-form-ms2={ms2}>{IDENTITY_STATE_TEXT[facts.ms2]}</span>
        </fieldset>
        <fieldset className="wb-identity-fieldset">
          <legend>标准品</legend>
          <label className="wb-identity-radio">
            <input
              type="radio"
              name={standardName}
              data-identity-standard="recorded"
              checked={standard === 'recorded'}
              onChange={() => setStandard('recorded')}
            />
            <span>recorded</span>
          </label>
          <label className="wb-identity-radio">
            <input
              type="radio"
              name={standardName}
              data-identity-standard="absent"
              checked={standard === 'absent'}
              onChange={() => setStandard('absent')}
            />
            <span>absent</span>
          </label>
          <span className="wb-identity-form-state" data-identity-form-standard={standard}>
            {IDENTITY_STATE_TEXT[facts.standard]}
          </span>
        </fieldset>
        <label className="wb-identity-field">
          <span>operator</span>
          <input
            type="text"
            value={operator}
            data-identity-operator=""
            placeholder="谁记录的"
            onChange={(event) => setOperator(event.target.value)}
          />
        </label>
        <label className="wb-identity-field">
          <span>note（可选）</span>
          <input
            type="text"
            value={note}
            data-identity-note=""
            placeholder="批次 / 标准品编号"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className="wb-toolbar-btn wb-identity-save"
          data-identity-save=""
          disabled={storageState !== 'ok'}
        >
          保存本地 identity
        </button>
        <div className="wb-identity-issues" data-identity-issues="" role="status">
          {issues.map((issue) => (
            <span className="wb-identity-issue" key={issue} data-identity-issue={issue.split(' ')[0]}>{issue}</span>
          ))}
        </div>
      </form>

      {storageState === 'ok' ? null : (
        <p className="wb-identity-warn" role="alert" data-identity-storage={storageState}>
          storage_unavailable · 本地存储不可写：MS2 与标准品无法记录，identity 门保持未确认。
        </p>
      )}

      <details className="wb-identity-annotations" data-identity-annotations="">
        <summary>外部注释（非证据）</summary>
        <div className="wb-identity-annotation-body">
          {facts.annotations.length === 0 ? (
            <p data-identity-annotations-empty="">annotations not_recorded（metabolite 表没有分类）</p>
          ) : (
            <ul>
              {facts.annotations.map((line) => (
                <li key={line} data-identity-annotation={line}>{line}</li>
              ))}
            </ul>
          )}
          <p className="wb-identity-annotations-note">
            外部注释只是上下文：不进证据、不进排序键、不进导出字段。
          </p>
        </div>
      </details>
    </section>
  );
}
