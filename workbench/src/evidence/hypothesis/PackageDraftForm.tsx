// Ticket 06: the package draft form, its history and the A4 print.
//
// The form records the method, the frozen B selection rule, the budget, the
// operator, the reason, the stopping rule and the human consequence, plus the
// explicit `我确认这个包没有经过实验验证` check. It writes only the local record
// store (`genieyumi.package.records.v1`, append-only): a saved draft is a
// `local draft`, never a sign-off, and it never authorizes planting. The print
// button is enabled only after a saved draft passes `checkDraft`, and the sheet
// it prints still says `not greenhouse authorization`.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PackageSelection } from '../../lib/package/candidates.ts';
import {
  appendPackageRecord,
  readPackageRecords,
  validatePackage,
  type PackageRecord,
  type PackageStorage,
} from '../../lib/package/record.ts';
import {
  CONFIRMATION_TEXT,
  buildDraftRecord,
  checkDraft,
  pinState,
  type DraftInput,
  type PinnedMember,
} from '../../lib/package/draft.ts';
import { sheetMemberOf, type SheetPackage } from '../../lib/package/sheet-html.ts';
import type { HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import type { IdentityFacts } from '../../lib/hypothesis/identity.ts';
import { PackageSheet } from './PackageSheet.tsx';
import { HostedPackagePanel } from './HostedPackagePanel.tsx';
import { packageDataset } from '../../lib/package/hosted.ts';
import type { RecordStorage } from '../../lib/hypothesis/human-records.ts';

interface DraftFields {
  method: string;
  selectionRule: string;
  budget: string;
  operator: string;
  reason: string;
  stoppingRule: string;
  consequenceText: string;
  notValidated: boolean;
}

function emptyFields(): DraftFields {
  // The method starts empty on purpose: the assembly stores `not_recorded`, and
  // the human must name the real method before a draft can be saved.
  return {
    method: '',
    selectionRule: '',
    budget: '',
    operator: '',
    reason: '',
    stoppingRule: '',
    consequenceText: '',
    notValidated: false,
  };
}

function fieldsFromRecord(record: PackageRecord): DraftFields {
  return {
    method: record.metabolite.method === 'not_recorded' ? '' : record.metabolite.method,
    selectionRule: record.selectionRules.rule === 'not_recorded' ? '' : record.selectionRules.rule,
    budget: record.budget === null ? '' : String(record.budget),
    operator: record.operator ?? '',
    reason: record.reason ?? '',
    stoppingRule: record.stoppingRule ?? '',
    consequenceText: record.consequence?.text ?? '',
    // A fresh explicit tick is required for every save: an old record's
    // confirmation is never re-used as a new one.
    notValidated: false,
  };
}

function revisionOf(detail: HypothesisDetail | undefined): number | null {
  if (detail === undefined || detail === null) return null;
  const value = detail.current_revision?.revision ?? detail.hypothesis?.current_revision;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The member revisions one record pins, in record order. */
function pinnedMembersOf(record: PackageRecord | null): PinnedMember[] | null {
  if (record === null) return null;
  return record.genes.map((member) => ({ geneId: member.gene.id, revision: member.revision }));
}

/** The member revisions the details currently record, in selection order. */
function currentMembersOf(
  genes: string[],
  details: Map<string, HypothesisDetail>,
): PinnedMember[] | null {
  const members: PinnedMember[] = [];
  for (const gene of genes) {
    const revision = revisionOf(details.get(gene));
    if (revision === null) return null;
    members.push({ geneId: gene, revision });
  }
  return members.length === 0 ? null : members;
}

export interface PackageDraftFormProps {
  selection: PackageSelection;
  /** The selected genes' details, keyed by gene id. */
  details: Map<string, HypothesisDetail>;
  /** The axis identity gate; `null` when it was never read. */
  identity: IdentityFacts | null;
  /** `window.localStorage`, or null when the browser denies it. */
  storage: PackageStorage | null;
  /** A single explicitly bound axis for reading, independent of the local draft gate. */
  readDataset?: string | null;
  /** Called after a save so the view re-reads its local record facts. */
  onSaved?: () => void;
}

export function PackageDraftForm({
  selection,
  details,
  identity,
  storage,
  readDataset = null,
  onSaved,
}: PackageDraftFormProps) {
  const [fields, setFields] = useState<DraftFields>(emptyFields);
  // The revision the consequence is written against, and the revision each
  // member was pinned at. Both are captured once and only move with the
  // explicit `重新 pin` action, so a new registry revision cannot be pinned
  // silently and a member that moved is named until the human re-pins.
  const [pinnedRevision, setPinnedRevision] = useState<number | null>(null);
  const [pinnedMembers, setPinnedMembers] = useState<PinnedMember[] | null>(null);
  const [historyTick, setHistoryTick] = useState(0);
  const [messages, setMessages] = useState<string[]>([]);
  const [generatedAt, setGeneratedAt] = useState(() => new Date().toISOString());
  const prefilled = useRef<string | null>(null);

  const records = useMemo(
    () => readPackageRecords(storage).filter((record) => record.packageId === selection.key),
    // `historyTick` re-reads after this form appended a record.
    [storage, selection.key, historyTick],
  );
  const latest = records.length === 0 ? null : records[records.length - 1];

  // Prefill once per axis: the latest draft of this axis, never the fields the
  // human is editing right now.
  useEffect(() => {
    if (prefilled.current === selection.key) return;
    prefilled.current = selection.key;
    setFields(latest === null ? emptyFields() : fieldsFromRecord(latest));
    setPinnedRevision(latest?.consequence?.revision ?? null);
    setPinnedMembers(pinnedMembersOf(latest));
    setMessages([]);
  }, [selection.key, latest]);

  // The pin is per member: a fresh draft (no saved record) pins every member at
  // its own current revision; a saved draft keeps its recorded member revisions
  // until `重新 pin` re-reads them.
  const pin = pinState(details, pinnedRevision, pinnedMembers);
  const displayRevision = pinnedRevision ?? pin.pinned;

  const input: DraftInput = {
    ...fields,
    identity,
    pinnedRevision,
    pinnedMembers,
  };
  const check = checkDraft(selection, details, input, generatedAt);
  const storageReady = storage !== null && storage !== undefined;
  let hostedCandidate: PackageRecord | null = null;
  if (check.ok) {
    try {
      const candidate = buildDraftRecord(selection, details, input, generatedAt);
      if (packageDataset(candidate, details) === readDataset) hostedCandidate = candidate;
    } catch { /* A missing binding keeps only the host write unavailable. */ }
  }
  const hostedStorage = storage && 'removeItem' in storage ? storage as RecordStorage : null;

  const update = (patch: Partial<DraftFields>) => setFields((current) => ({ ...current, ...patch }));

  const save = () => {
    if (!check.ok || !storageReady) return;
    const savedAt = new Date().toISOString();
    try {
      const record = buildDraftRecord(selection, details, input, savedAt);
      appendPackageRecord(storage, {
        ...record,
        // A new save supersedes the previous draft of this axis; both stay in
        // the history and nothing is deleted.
        supersedes: latest === null ? null : latest.packageId,
      });
      setGeneratedAt(savedAt);
      setPinnedRevision(record.consequence === null ? null : record.consequence.revision);
      setPinnedMembers(pinnedMembersOf(record));
      setHistoryTick((current) => current + 1);
      setMessages(['draft_saved · 已保存浏览器本地草稿 save local draft；没有 pipeline 回执（不构成温室授权）']);
      onSaved?.();
    } catch {
      setMessages(['draft_not_saved · 草稿没有保存：记录还不完整，或 revision 没有 pin']);
    }
  };

  // `重新 pin` re-reads the details: every member moves to its current
  // revision, the consequence revision moves to the highest of them, and the
  // basis hash follows from the new pinned spec.
  const repin = () => {
    const members = currentMembersOf(selection.genes, details);
    setPinnedMembers(members);
    setPinnedRevision(pin.current);
    setMessages(pin.current === null
      ? ['repin_not_recorded · 没有可 pin 的当前 revision']
      : [`repinned · 已重新 pin r${pin.current}；请确认 consequence 仍适用于这个 revision`]);
  };

  // The printable draft: the newest record that is still the current draft, and
  // only when every recorded gene's detail is present. A superseded draft is
  // never printed — it is history, not the decision.
  const printable = useMemo<SheetPackage[]>(() => {
    if (latest === null || latest.draftState !== 'draft') return [];
    const members = [];
    for (const member of latest.genes) {
      const detail = details.get(member.gene.id);
      if (detail === undefined) return [];
      members.push(sheetMemberOf(detail));
    }
    return members.length === 0 ? [] : [{ record: latest, members }];
  }, [latest, details]);

  // The print gate is the *saved* draft, not the live form: a record only
  // exists because the save button passed `checkDraft`, and `validatePackage`
  // re-checks the persisted facts. A superseded record is never printable, and
  // neither is a draft whose pinned revision has gone stale: an A4 must not be
  // printed for a revision that already moved.
  const savedRecordValid = latest !== null && validatePackage(latest).ok;
  const canPrint = printable.length > 0 && savedRecordValid && !pin.stale;

  return (
    <section
      className="wb-package-draft"
      data-package-draft={selection.key}
      data-package-draft-state={check.ok ? 'complete' : 'blocked'}
    >
      <header className="wb-package-draft-head">
        <h3 className="wb-package-draft-title">浏览器包表草稿 · local draft</h3>
        <span className="wb-package-draft-axis" data-package-draft-axis={selection.metaboliteId}>
          {selection.metaboliteId} · {selection.genes.length === 0 ? 'not assembled' : `${selection.genes.length} gene${selection.genes.length === 1 ? '' : 's'}`}
        </span>
      </header>
      <p className="wb-package-draft-note">
        保存会向当前浏览器 localStorage 追加一份包表草稿并保留旧草稿历史；没有 pipeline 回执，不是签核。
        本地草稿不构成温室授权 not greenhouse authorization。
      </p>

      <div className="wb-package-draft-pin" data-package-draft-pin-block="">
        <span className="wb-package-draft-pin-label">pinned revision</span>
        <span className="wb-package-draft-pin-value" data-package-draft-pin={displayRevision === null ? 'not_recorded' : `r${displayRevision}`}>
          {displayRevision === null ? 'not_recorded' : `r${displayRevision}`}
        </span>
        <span className="wb-package-draft-basis" data-package-draft-basis={pin.basisSha256 ?? 'not_recorded'} data-package-draft-basis-source={pin.hashSource}>
          basis sha256 {pin.basisSha256 ?? 'not_recorded'}（{pin.hashSource}）
        </span>
        <button
          type="button"
          className="wb-toolbar-btn wb-package-draft-repin"
          data-package-draft-repin=""
          onClick={repin}
        >
          重新 pin
        </button>
        {pin.stale ? (
          <span className="wb-package-draft-stale" role="alert" data-package-draft-stale={pin.current === null ? 'not_recorded' : `r${pin.current}`}>
            新 revision r{pin.current === null ? 'not_recorded' : pin.current} 尚未 pin
          </span>
        ) : null}
      </div>

      <div className="wb-package-draft-fields" data-package-draft-fields="">
        <label className="wb-package-draft-field">
          <span>代谢物方法</span>
          <input
            type="text"
            value={fields.method}
            data-package-draft-method=""
            placeholder="targeted LC-MS/MS（根系）"
            onChange={(event) => update({ method: event.target.value })}
          />
        </label>
        <label className="wb-package-draft-field is-wide">
          <span>B 选择规则（exploratory，不是 pre-registered，但必须冻结并写明）</span>
          <textarea
            value={fields.selectionRule}
            data-package-draft-selection-rule=""
            rows={3}
            placeholder="condition=ln；p_adj<0.05；|rho|>=0.5；gene→metabolite only"
            onChange={(event) => update({ selectionRule: event.target.value })}
          />
        </label>
        <label className="wb-package-draft-field">
          <span>budget（份）</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            value={fields.budget}
            data-package-draft-budget=""
            placeholder="60"
            onChange={(event) => update({ budget: event.target.value })}
          />
        </label>
        <label className="wb-package-draft-field">
          <span>operator</span>
          <input
            type="text"
            value={fields.operator}
            data-package-draft-operator=""
            placeholder="谁负责这个包"
            onChange={(event) => update({ operator: event.target.value })}
          />
        </label>
        <label className="wb-package-draft-field is-wide">
          <span>reason（为什么占这个名额）</span>
          <input
            type="text"
            value={fields.reason}
            data-package-draft-reason=""
            placeholder="B+C 名额：几个基因共享一个代谢物方法"
            onChange={(event) => update({ reason: event.target.value })}
          />
        </label>
        <label className="wb-package-draft-field is-wide">
          <span>stopping rule</span>
          <input
            type="text"
            value={fields.stoppingRule}
            data-package-draft-stopping-rule=""
            placeholder="湿实验 CI 下界 <0.20 即停止该包"
            onChange={(event) => update({ stoppingRule: event.target.value })}
          />
        </label>
        <label className="wb-package-draft-field is-wide">
          <span>human consequence（人写的后果；系统不替人补）</span>
          <textarea
            value={fields.consequenceText}
            data-package-draft-consequence=""
            rows={3}
            placeholder="若湿实验可检测到该关联，则进入下一季独立线 panel 候选；不改写 registry status。"
            onChange={(event) => update({ consequenceText: event.target.value })}
          />
        </label>
        <label className="wb-package-draft-confirm">
          <input
            type="checkbox"
            checked={fields.notValidated}
            data-package-draft-confirm=""
            onChange={(event) => update({ notValidated: event.target.checked })}
          />
          <span>{CONFIRMATION_TEXT}</span>
        </label>
      </div>

      <div className="wb-package-draft-issues" data-package-draft-issues={check.issues.length} role="status">
        {check.issues.map((issue) => (
          <p className="wb-package-draft-issue" key={`${issue.code}:${issue.field}`} data-package-draft-issue={issue.code}>
            {issue.code} · {issue.message}
          </p>
        ))}
      </div>

      <div className="wb-package-draft-actions">
        <button
          type="button"
          className="wb-toolbar-btn wb-package-draft-save"
          data-package-draft-save=""
          disabled={!check.ok || !storageReady}
          onClick={save}
        >
          保存浏览器草稿 save local draft
        </button>
        <span className="wb-package-draft-readonly" data-package-draft-can-print={canPrint ? 'true' : 'false'}>
          {check.ok ? 'draft 完整' : 'draft 未完成'}
          {storageReady ? '' : ' · storage_unavailable：不能保存'}
        </span>
      </div>

      <p className="wb-package-draft-rule">
        温室授权 = 打印的 A4 + 温室签收 + 实验室笔记本签名，不是 localStorage。
        local draft 只是草稿，不构成温室授权 not greenhouse authorization。
      </p>

      <div className="wb-package-draft-messages" role="status" data-package-draft-messages="">
        {messages.map((message) => (
          <p className="wb-package-draft-message" key={message} data-package-draft-message={message.split(' ')[0]}>
            {message}
          </p>
        ))}
      </div>

      <div className="wb-package-draft-history" data-package-draft-history={records.length}>
        <h4 className="wb-package-draft-history-title">本地草稿历史（新的在上）</h4>
        {records.length === 0 ? (
          <p className="wb-package-draft-history-empty" data-package-draft-history-empty="">
            还没有保存过草稿（not_assembled）
          </p>
        ) : (
          <ol className="wb-package-draft-records">
            {[...records].reverse().map((record, index) => {
              const state = record.draftState === 'superseded' ? 'superseded' : 'local draft';
              return (
                <li
                  className="wb-package-draft-record"
                  key={`${record.createdAt}:${index}`}
                  data-package-draft-record={record.createdAt}
                  data-package-draft-record-state={state}
                >
                  <span className="wb-package-draft-record-state">{state}</span>
                  <span className="wb-package-draft-record-time">{record.createdAt}</span>
                  <span className="wb-package-draft-record-facts">
                    {record.packageId} · r{record.consequence === null ? 'not_recorded' : record.consequence.revision}
                    {' · '}{record.operator ?? 'operator not_recorded'}
                    {' · budget '}{record.budget === null ? 'not_recorded' : record.budget}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <PackageSheet
        packages={printable}
        canPrint={canPrint}
        generatedAt={generatedAt}
        pending={latest !== null && latest.draftState === 'draft' && printable.length === 0}
      />
      {readDataset ? <HostedPackagePanel key={`${readDataset}:${selection.metaboliteId}`}
        candidate={hostedCandidate} dataset={readDataset} entity={selection.metaboliteId} storage={hostedStorage} />
        : <p data-hosted-package-binding-unavailable="">工作站包记录需要明确的数据集与代谢物绑定，当前尚不可读取或留存。</p>}
    </section>
  );
}
