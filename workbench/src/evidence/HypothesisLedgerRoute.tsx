import { writeClipboardText } from '../lib/browser-compat.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../canvas/icons.tsx';
import { HypothesisGoalEntry } from './HypothesisGoalEntry.tsx';
import { hypothesisQueryKey, resolveHypothesisGoalScope } from '../lib/hypothesis-goal-scope.ts';
import { useWorkbench } from '../store.ts';
import { datasetVersion, startResearchLabDraft } from '../lib/host-bridge.ts';
import { buildGroupPack, buildHypothesisStory, defenseReadText, frozenPageHtml, type GroupEntry, type StoryRead } from '../lib/hypothesis/story.ts';
import { absenceFor, readFailureCause } from '../lib/evidence/absence.ts';
import { AbsenceNote } from './AbsenceNote.tsx';
import { getRun, listRuns } from '../lib/runs/client.ts';
import { fetchRunRecord } from '../lib/runs/client.ts';
import {
  breadcrumbFor,
  decisionSourceFor,
  handoffNotice,
  handoffTarget,
  isMissingHypothesisError,
  revisionLabel,
} from '../lib/runs/handoff.ts';
import { downloadCsv, downloadJson } from '../lib/runs/download.ts';
import { pendingKey, reconcileHumanDecision, retryHumanDecision, prepareHumanDecision, submitHumanDecision, validateHumanDecision, readHumanDecisionDraft, writeHumanDecisionDraft, decisionDraftForPreparation, type DecisionEvent, type HumanDecisionAction, type HumanDecisionDraft, type HumanDecisionRequest, type SaveResult } from '../lib/hypothesis/human-decisions.ts';
import {
  DECISION_CHOICES,
  DECISION_LABELS,
  decisionCsv,
  decisionFileName,
  defenseCardFor,
  readLastDecision,
  writeLastDecision,
  type DefenseDecision,
  type DefenseDecisionChoice,
} from '../lib/runs/defense.ts';
import { stripComposite } from '../lib/runs/projection.ts';
import {
  getDefenseCard,
  getHypothesis,
  listHypotheses,
  researchLabStatus as fetchResearchLabStatus,
} from '../lib/hypothesis/client.ts';
import {
  HYPOTHESIS_STATUS_SHAPE,
  HYPOTHESIS_STATUS_TEXT,
  THRESHOLD_PROVENANCE_TEXT,
  thresholdProvenance,
  copyHypothesisReference,
  hypothesisStatus,
  itemQStatus,
  researchLabPrompt,
  proposalPrompt,
  verificationQuestion,
  researchLabState,
  type DefensePayload,
  type HypothesisDetail,
  type HypothesisListItem,
  type HypothesisListResponse,
  type HypothesisStatus,
  type ResearchLabStatus,
} from '../lib/hypothesis/ledger.ts';
import {
  PAIR_SORT_TEXT,
  conditionShape,
  evidenceStrip,
  scientificReading,
  foldPairs,
  rowMatchesStatuses,
  sortHypothesisItems,
  sortPairRows,
  type PairSortKey,
} from '../lib/hypothesis/facts.ts';
import { packageCandidateGroups } from '../lib/package/candidates.ts';
import { IDENTITY_CHANGED_EVENT, IDENTITY_KEY_PREFIX, readLocalIdentity } from '../lib/hypothesis/identity.ts';
import { PairLedgerList, StatusPill } from './hypothesis/PairLedgerList.tsx';
import { EvidenceStatusStrip } from './hypothesis/EvidenceStatusStrip.tsx';
import { HoldoutPanel } from './hypothesis/HoldoutPanel.tsx';
import { PackageAssemblyView } from './hypothesis/PackageAssemblyView.tsx';
import { ProvenanceStrip } from './hypothesis/ProvenanceStrip.tsx';
import { ArtifactReferencesPanel } from './hypothesis/ArtifactReferencesPanel.tsx';
import { IdentityAttestationsPanel } from './hypothesis/IdentityAttestationsPanel.tsx';
import { ClaimContextPanel } from './hypothesis/ClaimContextPanel.tsx';

// Ticket 02: the ledger's default unit is the pair. Ticket 04 adds the local
// package assembly as a third unit inside `hypotheses` — never a route, never a
// tab outside this surface. The third unit still leaves the detail pane to the
// selected hypothesis.
type HypothesisUnit = 'pair' | 'package' | 'hypothesis';

const HYPOTHESIS_UNIT_KEY = 'genieyumi.hypotheses.unit.v1';

/** Tolerant read: a corrupt or absent value falls back to the pair unit. */
function readHypothesisUnit(storage: Storage | null): HypothesisUnit {
  if (storage === null) return 'pair';
  try {
    const raw = storage.getItem(HYPOTHESIS_UNIT_KEY);
    if (raw === 'package') return 'package';
    return raw === 'hypothesis' ? 'hypothesis' : 'pair';
  } catch {
    return 'pair';
  }
}

function writeHypothesisUnit(storage: Storage | null, unit: HypothesisUnit): void {
  if (storage === null) return;
  try {
    storage.setItem(HYPOTHESIS_UNIT_KEY, unit);
  } catch {
    /* storage is optional; the unit still applies for this session */
  }
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function pairInputsFor(pair: string | null | undefined) {
  const match = pair?.match(/^([^:|]+):([^|]*)\|([^:|]+):([^|]*)$/);
  return match
    ? { srcType: match[1], srcId: match[2], dstType: match[3], dstId: match[4] }
    : { srcType: 'gene', srcId: '', dstType: 'metabolite', dstId: '' };
}

function readingOptionsFor(detail: HypothesisDetail, revision = detail.current_revision?.revision ?? detail.hypothesis.current_revision ?? null) {
  const entityId = scientificReading(detail, { revision }).identityEntityId;
  return { revision, investigationsComplete: true, localIdentity: entityId === null ? null : readLocalIdentity(browserStorage(), entityId) };
}

async function readDefense(id: string, revision: number): Promise<{ payload: DefensePayload | null; read: StoryRead }> {
  try {
    const payload = await getDefenseCard(id, revision);
    const matches = payload.hypothesis_id === id && payload.revision === revision;
    return { payload: matches ? payload : null, read: { cause: matches ? null : 'identity_mismatch', asOf: new Date().toISOString() } };
  } catch (error) {
    return { payload: null, read: { cause: readFailureCause(error, 'hypotheses'), asOf: new Date().toISOString() } };
  }
}

function defenseSourceFor(payload: DefensePayload | null, revision: number | null) {
  return `${payload ? `Defense 来源 ${payload.source ?? 'not_recorded'}；缺项 ` : 'Defense 标签未读取；'}fallback：revision r${revision ?? 'not_recorded'}（registry）。task / outcome 来自同版本 hypothesis detail；不能据此推断 defense 记录不存在。`;
}

function Section({
  title,
  children,
  open = false,
  dataName,
}: {
  title: string;
  children: React.ReactNode;
  open?: boolean;
  dataName: string;
}) {
  return (
    <details className="wb-hyp-section" open={open} data-hypothesis-section={dataName}>
      <summary>{title}</summary>
      <div className="wb-hyp-section-body" tabIndex={0} aria-label={`${title} 内容`}>{children}</div>
    </details>
  );
}

function value(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'not_recorded';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'not_recorded';
  return String(value);
}

function ThresholdLabel({ raw }: { raw: unknown }) {
  const label = thresholdProvenance(raw);
  return <span data-threshold-provenance={label}>{label}（{THRESHOLD_PROVENANCE_TEXT[label]}）</span>;
}

function CriteriaGroup({ label, items }: { label: string; items?: Array<Record<string, any>> }) {
  return (
    <div className="wb-hyp-criteria" data-criteria-group={label}>
      <h4>{label}</h4>
      {items && items.length > 0 ? (
        <ul>
          {items.map((item, index) => (
            <li key={`${item.text}-${index}`}>
              <span>{item.text}</span>
              <em>{item.source ?? 'not_recorded'}</em>
            </li>
          ))}
        </ul>
      ) : (
        <div className="wb-index-state">not_recorded</div>
      )}
    </div>
  );
}

function CriteriaBlock({ criteria }: { criteria: Record<string, any> | undefined }) {
  if (!criteria) return <div className="wb-index-state">判据 not_recorded</div>;
  const primary = criteria.primary ?? {};
  const secondary = Array.isArray(criteria.secondary) ? criteria.secondary : [];
  return (
    <>
      <div className="wb-hyp-criteria-title">主调查</div>
      <p>修订记录的阈值来源：<ThresholdLabel raw={primary.threshold_provenance} /></p>
      <div className="wb-hyp-criteria-grid">
        <CriteriaGroup label="支持" items={primary.support} />
        <CriteriaGroup label="反驳" items={primary.refute} />
        <CriteriaGroup label="证据不足" items={primary.inconclusive} />
      </div>
      {secondary.map((block: Record<string, any>, index: number) => (
        <div key={`${block.task_type}-${index}`}>
          <div className="wb-hyp-criteria-title">次要调查 · {value(block.task_type)}</div>
          <p>修订记录的阈值来源：<ThresholdLabel raw={block.threshold_provenance} /></p>
          <div className="wb-hyp-criteria-grid">
            <CriteriaGroup label="支持" items={block.support} />
            <CriteriaGroup label="反驳" items={block.refute} />
            <CriteriaGroup label="证据不足" items={block.inconclusive} />
          </div>
        </div>
      ))}
    </>
  );
}

function RunTable({ runs }: { runs: Array<Record<string, any>> }) {
  if (!runs || runs.length === 0) return <div className="wb-index-state">未运行</div>;
  return (
    <table className="wb-index-table wb-hyp-table" data-run-table="">
      <thead>
        <tr>
          <th scope="col">run</th>
          <th scope="col">outcome</th>
          <th scope="col">q 门控</th>
          <th scope="col">主指标</th>
          <th scope="col">n</th>
          <th scope="col">95% CI</th>
          <th scope="col">p</th>
          <th scope="col">q（家族 BH）</th>
          <th scope="col">failure mode</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => (
          <tr key={run.run_id} data-hyp-run={run.run_id}>
            <td className="wb-index-project">{run.run_id}</td>
            <td>{value(run.outcome)}</td>
            <td>{value(run.q_outcome)}</td>
            <td>
              {value(run.primary_metric?.label)} {value(run.primary_metric?.value)}
            </td>
            <td className="wb-index-num">{value(run.n)}</td>
            <td className="wb-index-num">[{value(run.ci_low)}, {value(run.ci_high)}]</td>
            <td className="wb-index-num">{value(run.p)}</td>
            <td className="wb-index-num">
              {value(run.q_value)} · {run.q_batch ? String(run.q_batch) : 'batch not_recorded'} · family {value(run.family_size)}
            </td>
            <td>{value(run.failure_mode)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function InvestigationTable({ investigations }: { investigations: Array<Record<string, any>> }) {
  if (!investigations || investigations.length === 0) return <div className="wb-index-state">未运行</div>;
  return (
    <div className="wb-hyp-investigations">
      {investigations.map((investigation) => {
        const latest = investigation.latest_run;
        const execution = investigation.execution_status;
        const failed = execution === 'error' || latest?.outcome === 'error';
        return (
          <details key={investigation.investigation_id} className="wb-hyp-investigation" open={investigation.primary === true}>
            <summary>
              <span>{investigation.task_type}</span>
              <span>{investigation.primary ? '主调查' : '次要调查'}</span>
              <span data-execution-status={execution}>{failed ? '运行失败' : execution ?? 'not_run'}</span>
              <span>outcome {value(latest?.outcome)}</span>
              <span>q 门控 {value(latest?.q_outcome)}</span>
              <span>runs {investigation.run_count}{investigation.truncated ? '（截断）' : ''}</span>
            </summary>
            <div className="wb-hyp-section-body" tabIndex={0} aria-label="调查详情">
              <p>
                revision r{value(investigation.revision)} · variant {value(investigation.variant)} ·
                condition {value(investigation.spec_summary?.condition)} ·
                direction {value(investigation.spec_summary?.direction)} ·
                alpha {value(investigation.spec_summary?.alpha)} ·
                min_effect {value(investigation.spec_summary?.min_effect)} ·
                min_n {value(investigation.spec_summary?.min_n)}
              </p>
              <RunTable runs={investigation.runs ?? []} />
            </div>
          </details>
        );
      })}
    </div>
  );
}

function DiffBlock({ diff }: { diff: Record<string, any> | null | undefined }) {
  if (!diff) return <div className="wb-index-state">没有可比较的 revision diff。</div>;
  const thresholds = diff.thresholds ?? {};
  return (
    <div className="wb-hyp-diff" data-revision-diff="">
      <div>claim 变化：{diff.claim_changed ? '是' : '否'} · decision_rule 变化：{diff.decision_rule_changed ? '是' : '否'}</div>
      <table className="wb-index-table wb-hyp-table">
        <thead><tr><th scope="col">阈值</th><th scope="col">前</th><th scope="col">后</th></tr></thead>
        <tbody>
          {Object.entries(thresholds).map(([key, pair]) => (
            <tr key={key} data-diff-threshold={key}>
              <td>{key}</td>
              <td>{value((pair as Record<string, any>).before)}</td>
              <td>{value((pair as Record<string, any>).after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(diff.task_threshold_provenance ?? []).map((entry: Record<string, unknown>, index: number) => <div key={index} data-task-provenance-diff={String(entry.task)}>{value(entry.task)}：<ThresholdLabel raw={entry.before} /> → <ThresholdLabel raw={entry.after} /></div>)}
      <div>task 增：{(diff.tasks_added ?? []).join(', ') || 'none'} · task 删：{(diff.tasks_removed ?? []).join(', ') || 'none'}</div>
      <div>contributions 增：{(diff.contributions_added ?? []).join(', ') || 'none'} · 删：{(diff.contributions_removed ?? []).join(', ') || 'none'}</div>
      <div>edge 增：{(diff.evidence_edge_ids_added ?? []).join(', ') || 'none'} · 删：{(diff.evidence_edge_ids_removed ?? []).join(', ') || 'none'}</div>
    </div>
  );
}

export function HypothesisLedgerRoute() {
  const initialReading = useRef(useWorkbench.getState().reading.hypotheses).current;
  const rememberReading = useWorkbench((state) => state.rememberReading);
  const readingRestore = useWorkbench((state) => state.readingRestore);
  const notify = useWorkbench((state) => state.notify);
  const hypothesisFocus = useWorkbench((state) => state.hypothesisFocus);
  const clearHypothesisFocus = useWorkbench((state) => state.clearHypothesisFocus);
  const hypothesisPairFocus = useWorkbench((state) => state.hypothesisPairFocus);
  const clearHypothesisPairFocus = useWorkbench((state) => state.clearHypothesisPairFocus);
  const runHandoff = useWorkbench((state) => state.runHandoff);
  const clearRunHandoff = useWorkbench((state) => state.clearRunHandoff);
  const focusRun = useWorkbench((state) => state.focusRun);
  const createHypothesisRequests = useWorkbench((state) => state.createHypothesisRequests);
  const setRoute = useWorkbench((state) => state.setRoute);
  const focusStoryRun = useWorkbench((state) => state.focusRun);
  const [list, setList] = useState<HypothesisListResponse | null>(null);
  const [appliedQueryKey, setAppliedQueryKey] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [statuses, setStatuses] = useState<string[]>(initialReading?.statuses ?? []);
  const [condition, setCondition] = useState(initialReading?.condition ?? '');
  const [dataset, setDataset] = useState(initialReading?.dataset ?? '');
  const [scope, setScope] = useState<'current' | 'all'>(initialReading?.scope ?? 'current');
  const [pairInputs, setPairInputs] = useState(() => pairInputsFor(initialReading?.pair));
  const [pair, setPair] = useState<string | null>(initialReading?.pair ?? null);
  const [offset, setOffset] = useState(initialReading?.offset ?? 0);
  const [selectedId, setSelectedId] = useState<string | null>(initialReading?.id ?? null);
  const [selectedRevision, setSelectedRevision] = useState<number | null>(initialReading?.revision ?? null);
  const [revisionUnrecorded, setRevisionUnrecorded] = useState(initialReading?.revisionUnrecorded === true);
  const [identityRefresh, setIdentityRefresh] = useState(0);
  const [currentDataset, setCurrentDataset] = useState<string | null>(null);
  const detailRequest = useRef(0);
  const listRequest = useRef(0);
  const [detail, setDetail] = useState<HypothesisDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [defenseResult, setDefenseResult] = useState<{ id: string; revision: number; payload: DefensePayload | null; read: StoryRead } | null>(null);
  const [defenseRetry, setDefenseRetry] = useState(0);
  const [compareFrom, setCompareFrom] = useState<number | null>(null);
  const [compareTo, setCompareTo] = useState<number | null>(null);
  const [researchStatus, setResearchStatus] = useState<ResearchLabStatus | null>(null);
  const [researchNote, setResearchNote] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [storyProvenance, setStoryProvenance] = useState<Record<string, any> | null>(null);
  const [groupBusy, setGroupBusy] = useState(false);
  const [storyRunToken, setStoryRunToken] = useState<string | null>(null);
  const [storyRead, setStoryRead] = useState<StoryRead>({ cause: 'loading', asOf: null });
  const [storyRetry, setStoryRetry] = useState(0);
  const [decisionDrafts, setDecisionDrafts] = useState<Record<string, HumanDecisionDraft>>({});
  const draftRef = useRef<Record<string, HumanDecisionDraft>>({});
  const [draftErrorKey, setDraftErrorKey] = useState('');
  const [decisionValidation, setDecisionValidation] = useState<string | null>(null);
  const [lastDecision, setLastDecision] = useState<DefenseDecision | null>(null);
  const [decisionNote, setDecisionNote] = useState<string | null>(null);
  const [hostDecision, setHostDecision] = useState<{ key: string; state: string; head: string | null; event: DecisionEvent | null; current: DecisionEvent | null; events: DecisionEvent[]; request?: HumanDecisionAction; error?: string }>({ key: '', state: 'unavailable', head: null, event: null, current: null, events: [] });
  const hostGeneration = useRef({ key: '', version: 0, operation: 0 });
  const [width, setWidth] = useState(0);
  const [unit, setUnit] = useState<HypothesisUnit>(() => readHypothesisUnit(browserStorage()));
  const [sortKey, setSortKey] = useState<PairSortKey>(initialReading?.sort ?? 'updated_desc');
  const observerRef = useRef<ResizeObserver | null>(null);

  const chooseUnit = (next: HypothesisUnit) => {
    setUnit(next);
    setOffset(0);
    writeHypothesisUnit(browserStorage(), next);
  };

  const attach = useCallback((element: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!element) return;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      if (next > 0) setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observerRef.current = observer;
  }, []);

  const loadList = useCallback(() => {
    const request = ++listRequest.current;
    const queryKey = hypothesisQueryKey({ pair, condition, dataset, scope, statuses: [] });
    setListLoading(true);
    setListError(null);
    void listHypotheses({
      // The status filter is applied to the folded unit below: a per-hypothesis
      // server filter would return half a duplicate pair and recreate the
      // silent canonical pick this ticket removes. Condition, dataset and pair
      // stay server-side query-string filters.
      condition: condition || null,
      datasetVersion: dataset || null,
      scope,
      pair,
      limit: 50,
      offset,
    })
      .then(result => { if (request === listRequest.current) { setList(result); setAppliedQueryKey(queryKey); } })
      .catch((error: unknown) => { if (request === listRequest.current) setListError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (request === listRequest.current) setListLoading(false); });
  }, [condition, dataset, scope, pair, offset]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    void fetchResearchLabStatus()
      .then(setResearchStatus)
      .catch(() => setResearchStatus({ installed: null, broken: null, reason: 'status_unavailable' }));
  }, []);

  useEffect(() => {
    const refresh = () => setIdentityRefresh(value => value + 1);
    const storageChanged = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(IDENTITY_KEY_PREFIX)) refresh();
    };
    window.addEventListener(IDENTITY_CHANGED_EVENT, refresh);
    window.addEventListener('storage', storageChanged);
    return () => {
      window.removeEventListener(IDENTITY_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', storageChanged);
    };
  }, []);

  const openDetail = useCallback((id: string, compare?: { from: number; to: number } | null, requestedRevision: number | null = null, unrecorded = false) => {
    const request = ++detailRequest.current;
    setSelectedId(id);
    setSelectedRevision(requestedRevision);
    setRevisionUnrecorded(unrecorded);
    setDetail(null);
    setStoryProvenance(null);
    setStoryRead({ cause: 'loading', asOf: null });
    setDetailLoading(true);
    setDetailError(null);
    void getHypothesis(id, compare ?? null)
      .then((result) => {
        if (request !== detailRequest.current) return;
        setDetail(result);
        if (requestedRevision === null && !unrecorded) setSelectedRevision(result.current_revision?.revision ?? result.hypothesis.current_revision ?? null);
        const revisions = result.revisions ?? [];
        if (compare === undefined || compare === null) {
          const current = result.current_revision?.revision ?? revisions[0]?.revision ?? null;
          const previous = revisions.find((revision) => revision.revision !== current)?.revision ?? null;
          setCompareFrom(previous);
          setCompareTo(current);
        }
      })
      .catch((error: unknown) => {
        if (request !== detailRequest.current) return;
        setDetail(null);
        setDetailError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => { if (request === detailRequest.current) setDetailLoading(false); });
  }, []);

  useEffect(() => {
    if (runHandoff === null) return;
    openDetail(runHandoff.hypothesisId, null, runHandoff.revision, runHandoff.revision === null);
  }, [runHandoff?.nonce, runHandoff?.hypothesisId, openDetail]);

  useEffect(() => {
    if (useWorkbench.getState().runHandoff !== null) return;
    const saved = useWorkbench.getState().reading.hypotheses;
    if (!saved) return;
    setStatuses(saved.statuses);
    setCondition(saved.condition);
    setDataset(saved.dataset);
    setScope(saved.scope);
    setPair(saved.pair);
    setPairInputs(pairInputsFor(saved.pair));
    setOffset(saved.offset);
    setSortKey(saved.sort);
    if (saved.id) openDetail(saved.id, null, saved.revision, saved.revisionUnrecorded === true);
    else { setSelectedId(null); setSelectedRevision(null); setRevisionUnrecorded(false); setDetail(null); }
  }, [readingRestore, openDetail]);

  useEffect(() => {
    rememberReading({ hypotheses: { id: selectedId, revision: selectedRevision, ...(revisionUnrecorded ? { revisionUnrecorded: true as const } : {}), condition, dataset, statuses, scope, pair, offset, sort: sortKey } });
  }, [selectedId, selectedRevision, revisionUnrecorded, condition, dataset, statuses, scope, pair, offset, sortKey, rememberReading]);

  useEffect(() => {
    let alive = true;
    setCurrentDataset(null);
    void datasetVersion().then(version => { if (alive) setCurrentDataset(version); });
    return () => { alive = false; };
  }, [detail?.hypothesis.hypothesis_id, storyRetry]);

  useEffect(() => {
    if (hypothesisFocus === null) return;
    openDetail(hypothesisFocus.id);
    clearHypothesisFocus();
  }, [hypothesisFocus, openDetail, clearHypothesisFocus]);

  useEffect(() => {
    if (hypothesisPairFocus === null) return;
    const nextPair = {
      srcType: hypothesisPairFocus.srcType,
      srcId: hypothesisPairFocus.srcId,
      dstType: hypothesisPairFocus.dstType,
      dstId: hypothesisPairFocus.dstId,
    };
    setPairInputs(nextPair);
    setPair(`${nextPair.srcType}:${nextPair.srcId}|${nextPair.dstType}:${nextPair.dstId}`);
    if (hypothesisPairFocus.condition !== null) setCondition(hypothesisPairFocus.condition);
    setSelectedId(null);
    setOffset(0);
    clearHypothesisPairFocus();
  }, [hypothesisPairFocus, clearHypothesisPairFocus]);

  const defenseRevision = revisionUnrecorded ? null : selectedRevision ?? detail?.current_revision?.revision
    ?? detail?.hypothesis.current_revision
    ?? null;

  const hostTarget = detail && defenseRevision !== null && detail.hypothesis.dataset_version
    ? { hypothesis_id: detail.hypothesis.hypothesis_id, revision: defenseRevision, dataset_version: detail.hypothesis.dataset_version }
    : null;
  const hostKey = hostTarget ? pendingKey(hostTarget) : '';
  if (hostGeneration.current.key !== hostKey) {
    hostGeneration.current = { key: hostKey, version: hostGeneration.current.version + 1, operation: hostGeneration.current.operation + 1 };
  }
  const persistedDraft = useMemo(() => {
    if (!hostTarget) return null;
    try { return readHumanDecisionDraft(window.localStorage, hostTarget); } catch { return null; }
  }, [hostKey]);
  const draft = decisionDrafts[hostKey] ?? persistedDraft ?? { choice: 'deferred' as DefenseDecisionChoice, reason: '', operator: 'postdoc', budget: 60, override: '', changeReason: '' };
  const { choice: defenseChoice, reason: defenseReason, operator: defenseOperator, budget: defenseBudget, override: defenseOverride, changeReason: decisionChangeReason } = draft;
  const updateDraft = (change: Partial<typeof draft>) => {
    const updated = { ...(draftRef.current[hostKey] ?? draft), ...change };
    draftRef.current[hostKey] = updated;
    setDecisionDrafts(current => ({ ...current, [hostKey]: updated }));
    let saved = false;
    try { saved = !!hostTarget && writeHumanDecisionDraft(window.localStorage, hostTarget, updated); } catch { /* unavailable */ }
    setDraftErrorKey(saved ? '' : hostKey);
    setDecisionValidation(null);
  };
  const setDefenseChoice = (choice: DefenseDecisionChoice) => updateDraft({ choice });
  const setDefenseReason = (reason: string) => updateDraft({ reason });
  const setDefenseOperator = (operator: string) => updateDraft({ operator });
  const setDefenseBudget = (budget: number) => updateDraft({ budget });
  const setDefenseOverride = (override: string) => updateDraft({ override });
  const setDecisionChangeReason = (changeReason: string) => updateDraft({ changeReason });

  const startHostOperation = () => {
    const { key, version } = hostGeneration.current;
    const operation = ++hostGeneration.current.operation;
    return () => hostGeneration.current.key === key && hostGeneration.current.version === version && hostGeneration.current.operation === operation;
  };
  const applyHostResult = (key: string, result: SaveResult) => setHostDecision(previous => ({
    key, state: result.state,
    head: result.read ? result.read.head : previous.key === key ? previous.head : null,
    event: result.event ?? (result.read ? result.read.events.at(-1) ?? null : previous.key === key ? previous.event : null),
    current: result.read ? result.read.current : previous.key === key ? previous.current : null,
    events: result.read ? result.read.events : previous.key === key ? previous.events : [],
    request: result.request, error: result.error,
  }));

  useEffect(() => () => { hostGeneration.current.version++; hostGeneration.current.operation++; }, []);

  useEffect(() => {
    if (!hostTarget) return;
    setDecisionValidation(null);
    const key = hostKey;
    const valid = startHostOperation();
    setHostDecision({ key, state: 'loading', head: null, event: null, current: null, events: [] });
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch {
      storage = null;
    }
    void reconcileHumanDecision(storage, hostTarget, fetch, valid).then(result => { if (valid()) applyHostResult(key, result); });
  }, [hostKey]);

  useEffect(() => {
    if (detail === null || defenseRevision === null) {
      setLastDecision(null);
      return;
    }
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    setLastDecision(readLastDecision(storage, detail.hypothesis.hypothesis_id, defenseRevision));
    setDecisionNote(null);
  }, [detail?.hypothesis.hypothesis_id, defenseRevision]);

  useEffect(() => {
    setDefenseResult(null);
    if (detail === null || defenseRevision === null) {
      return;
    }
    let cancelled = false;
    const id = detail.hypothesis.hypothesis_id;
    void readDefense(id, defenseRevision)
      .then((result) => { if (!cancelled) setDefenseResult({ id, revision: defenseRevision, ...result }); });
    return () => { cancelled = true; };
  }, [detail?.hypothesis.hypothesis_id, defenseRevision, defenseRetry]);

  const selectRow = (id: string) => {
    clearRunHandoff();
    openDetail(id);
  };

  const togglePick = (id: string) => {
    setPicked((current) => (current.includes(id)
      ? current.filter((entry) => entry !== id)
      : [...current, id]));
  };

  const toggleStatus = (status: string) => {
    setOffset(0);
    setStatuses((current) => (current.includes(status)
      ? current.filter((value) => value !== status)
      : [...current, status]));
  };

  const applyPair = () => {
    setOffset(0);
    setPair(pairInputs.srcId.trim() === '' && pairInputs.dstId.trim() === ''
      ? null
      : `${pairInputs.srcType}:${pairInputs.srcId.trim()}|${pairInputs.dstType}:${pairInputs.dstId.trim()}`);
  };

  const copyText = async (text: string, label: string) => {
    try {
      await writeClipboardText(text);
      notify('success', `${label}已复制。`);
    } catch {
      notify('error', '复制失败；请检查剪贴板权限。');
    }
  };

  const currentDefenseResult = defenseResult
    && defenseResult.id === detail?.hypothesis.hypothesis_id
    && defenseResult.revision === defenseRevision
    ? defenseResult
    : null;
  const currentDefensePayload = currentDefenseResult?.payload ?? null;
  const defenseRead = currentDefenseResult?.read ?? { cause: 'loading' as const, asOf: null };
  const historicalReading = detail !== null && defenseRevision !== (detail.current_revision?.revision ?? detail.hypothesis.current_revision);
  const defenseSource = historicalReading
    ? `所选 r${defenseRevision} 来源标签 · ${currentDefensePayload ? `Defense 来源 ${currentDefensePayload.source ?? 'not_recorded'}` : '读取不可用'}；未使用当前版本的标签或统计。`
    : defenseSourceFor(currentDefensePayload, defenseRevision);
  const defense = detail === null || historicalReading
    ? null
    : defenseCardFor(detail, {
      currentDatasetVersion: currentDataset,
      labels: currentDefensePayload?.labels ?? null,
      rediscovery: currentDefensePayload?.rediscovery ?? null,
    });

  const recordDefenseDecision = () => {
    if (detail === null || defense === null || defenseRevision === null) return;
    const reason = defenseReason.trim();
    const operator = defenseOperator.trim();
    const budget = Number(defenseBudget);
    if (reason === '' || operator === '') {
      notify('error', '决定需要理由和 operator；不会写入不完整记录。');
      return;
    }
    if (!Number.isFinite(budget) || budget < 0) {
      notify('error', '决定需要有效的 budget（行数）。');
      return;
    }
    if (defense.vanished === true && defenseChoice === 'selected' && defenseOverride.trim() === '') {
      notify('error', '已消失的假设需要显式 override 理由才能继续推进。');
      return;
    }
    const entry: DefenseDecision = {
      hypothesisId: detail.hypothesis.hypothesis_id,
      revision: defenseRevision,
      decision: defenseChoice,
      decisionSource: 'human',
      reason,
      operator,
      budget: Math.trunc(budget),
      decidedAt: new Date().toISOString(),
    };
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    try {
      writeLastDecision(storage, entry);
    } catch {
      notify('error', '本地存储不可用；决定未记录。');
      return;
    }
    setLastDecision(entry);
    setDefenseReason('');
    setDecisionNote('已记录到本地浏览器存储；不改 hypothesis.status，也不写 registry。');
    notify('success', '本地决定草稿已保存；没有 pipeline 回执。');
  };

  const recordHostDecision = async (action: 'decision' | 'correction' | 'withdrawal' = 'decision') => {
    if (!hostTarget || hostDecision.key !== hostKey || !['ready', 'recorded'].includes(hostDecision.state)) return;
    if (action !== 'decision' && (!hostDecision.current || !hostDecision.head || !decisionChangeReason.trim())) {
      notify('error', '更正或撤回需要当前决定和变更理由。');
      return;
    }
    if (!defenseOperator.trim() || (action !== 'withdrawal' && (!defenseReason.trim() || !Number.isSafeInteger(defenseBudget) || defenseBudget < 0 || (defense?.vanished === true && defenseChoice === 'selected' && !defenseOverride.trim())))) {
      notify('error', '需要理由、operator、非负整数 budget 和必要的 override 理由。');
      return;
    }
    const decision: HumanDecisionRequest = { ...hostTarget, request_id: crypto.randomUUID(), expected_head: hostDecision.head, decision: defenseChoice, reason: defenseReason.trim(), operator: defenseOperator.trim(), budget: defenseBudget, override_reason: defenseOverride.trim() || null };
    const request: HumanDecisionAction = action === 'withdrawal'
      ? { ...hostTarget, request_id: decision.request_id, expected_head: hostDecision.head!, kind: 'withdrawal', change_reason: decisionChangeReason.trim(), operator: defenseOperator.trim() }
      : action === 'correction' ? { ...decision, kind: 'correction', change_reason: decisionChangeReason.trim() } : decision;
    const validation = validateHumanDecision(request);
    if (validation) { setDecisionValidation(validation); return; }
    setDecisionValidation(null);
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { /* fail closed */ }
    const key = hostKey;
    const valid = startHostOperation();
    setHostDecision({ ...hostDecision, state: 'submitting' });
    const result = await submitHumanDecision(storage, request, fetch, valid);
    if (!valid()) return;
    if (result.state === 'invalid') { setDecisionValidation(result.error ?? '请求不合法。'); setHostDecision(hostDecision); return; }
    applyHostResult(key, result);
  };

  const recoverHostDecision = async (action: 'reconcile' | 'retry' | 'prepare') => {
    if (!hostTarget || hostDecision.key !== hostKey) return;
    const key = hostKey;
    const valid = startHostOperation();
    const saved = action === 'prepare' ? hostDecision.request : undefined;
    if (saved) {
      updateDraft(decisionDraftForPreparation(draftRef.current[key] ?? decisionDrafts[key] ?? persistedDraft, saved));
    }
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { /* unavailable */ }
    setHostDecision(previous => ({ ...previous, state: 'loading' }));
    const result = action === 'retry' ? await retryHumanDecision(storage, hostTarget, fetch, valid)
      : action === 'prepare' ? await prepareHumanDecision(storage, hostTarget, fetch, valid, () => draftRef.current[key] ?? draft)
        : await reconcileHumanDecision(storage, hostTarget, fetch, valid);
    if (!valid()) return;
    applyHostResult(key, result);
  };

  const exportDefenseDecision = (kind: 'json' | 'csv') => {
    if (lastDecision === null) return;
    const base = decisionFileName(lastDecision.hypothesisId, lastDecision.revision);
    if (kind === 'json') downloadJson(`${base}.json`, [lastDecision]);
    else downloadCsv(`${base}.csv`, decisionCsv([lastDecision]));
    notify('success', `本地决定已导出 ${kind.toUpperCase()}；未写入 registry。`);
  };

  const researchState = researchLabState(researchStatus);
  const readingOptions = useMemo(() => detail ? readingOptionsFor(detail, defenseRevision) : {}, [detail, defenseRevision, identityRefresh]);
  const storyReading = { ...readingOptions, defenseRead, defenseSource };
  const scientificText = detail ? scientificReading(detail, readingOptions).text : '';
  const prompt = detail ? `${researchLabPrompt(detail)}\n\n${scientificText}` : '';
  const proposal = detail ? proposalPrompt(detail) : '';
  const question = detail ? verificationQuestion(detail) : null;

  // Selection → canvas: one pending request per hypothesis, none delivered.
  // The question is the research start's own wording, so the same answer
  // contract applies; the hypothesis id travels on the node.
  /** Join a detail's latest run to the runs bridge for its provenance. */
  const loadProvenance = useCallback(async (detail: HypothesisDetail): Promise<{ provenance: Record<string, any> | null; token: string | null; read: StoryRead }> => {
    const result = (cause: StoryRead['cause'], provenance: Record<string, any> | null = null, token: string | null = null) => ({
      provenance, token, read: { cause, asOf: new Date().toISOString() },
    });
    const revision = detail.current_revision?.revision ?? detail.hypothesis.current_revision;
    const runId = detail.investigations?.find(entry => entry.revision === revision)?.latest_run?.run_id;
    if (typeof runId !== 'string' || runId === '') return result('no_record');
    try {
      const catalog = await listRuns();
      const row = catalog.runs.find((candidate) => candidate.run_id === runId);
      if (row === undefined) {
        if (catalog.roots.length === 0 || catalog.roots.some(root => !root.available)) return result('api_error');
        if (catalog.truncated || catalog.roots.some(root => root.truncated)) return result('truncated');
        return result('no_record');
      }
      const run = await getRun(row.token);
      if (run.invalid) return result('api_error');
      const provenance = run.record?.provenance ?? null;
      return result(provenance === null ? 'no_record' : null, provenance, row.token);
    } catch (error) {
      return result(readFailureCause(error, 'runs'));
    }
  }, []);

  const exportGroupPack = async (mode: 'citable' | 'internal') => {
    if (picked.length === 0) return;
    if (picked.length > 10) {
      notify('error', '一次最多打包 10 条假设；请先缩小选择。');
      return;
    }
    setGroupBusy(true);
    try {
      const entries: GroupEntry[] = [];
      for (const id of picked) {
        const detail = await getHypothesis(id);
        const { provenance, token, read } = await loadProvenance(detail);
        const revision = detail.current_revision?.revision ?? detail.hypothesis.current_revision ?? null;
        const defenseRead = revision === null
          ? { payload: null, read: { cause: 'no_record' as const, asOf: new Date().toISOString() } }
          : await readDefense(id, revision);
        entries.push({
          detail,
          defense: defenseCardFor(detail, { labels: defenseRead.payload?.labels ?? null, rediscovery: defenseRead.payload?.rediscovery ?? null, currentDatasetVersion: currentDataset }),
          story: buildHypothesisStory(detail, provenance, token, read),
          reading: { ...readingOptionsFor(detail), defenseRead: defenseRead.read, defenseSource: defenseSourceFor(defenseRead.payload, revision) },
        });
      }
      const pack = buildGroupPack(entries, new Date().toISOString(), mode);
      if (pack.mode === 'citable' && pack.blocked.length > 0) {
        notify('error', `可引用整组包被拒绝：${pack.blocked.join('、')} 缺链；请导出内部草稿包。`);
        return;
      }
      const url = URL.createObjectURL(new Blob([pack.html], { type: 'text/html' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = pack.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      notify('success', mode === 'citable'
        ? `已导出 ${entries.length} 条的可引用整组包。`
        : `已导出 ${entries.length} 条的内部审阅草稿${pack.blocked.length > 0 ? `（${pack.blocked.length} 条缺环）` : ''}。`);
    } catch (error) {
      notify('error', `导出整组包失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setGroupBusy(false);
    }
  };

  // The registry knows the run id; the runs bridge knows its token and
  // provenance. Join them here rather than adding a field to the ledger API.
  useEffect(() => {
    if (detail === null) {
      setStoryProvenance(null);
      setStoryRunToken(null);
      setStoryRead({ cause: 'loading', asOf: null });
      return;
    }
    let alive = true;
    setStoryProvenance(null);
    setStoryRunToken(null);
    setStoryRead({ cause: 'loading', asOf: null });
    void loadProvenance(detail)
      .then((found) => {
        if (!alive) return;
        setStoryProvenance(found.provenance);
        setStoryRunToken(found.token);
        setStoryRead(found.read);
      });
    return () => { alive = false; };
  }, [detail, loadProvenance, storyRetry]);

  const story = detail === null ? null : buildHypothesisStory(detail, storyProvenance, storyRunToken, storyRead);

  const addToCanvas = (entries: Array<{ id: string; question: string | null }>) => {
    const usable = entries.filter((entry): entry is { id: string; question: string } => entry.question !== null);
    const skipped = entries.length - usable.length;
    if (usable.length === 0) {
      notify('error', '这些假设缺少 pair 或 condition，无法组成验证问题。');
      return;
    }
    createHypothesisRequests(usable.map((entry) => {
      const source = detail?.hypothesis.hypothesis_id === entry.id ? detail.hypothesis : list?.items.find(item => item.hypothesis_id === entry.id);
      return { hypothesisId: entry.id, question: `${entry.question}\n来源：hypothesis=${entry.id} · revision=${source?.current_revision ?? 'not_recorded'} · dataset=${source?.dataset_version ?? 'not_recorded'} · condition=${source?.condition ?? 'not_recorded'}\n${detail?.hypothesis.hypothesis_id === entry.id ? scientificText : '待验证的问题；列表不能替代完整科学记录，统计范围与限制需打开所选版本核对。'}` };
    }));
    setPicked([]);
    setRoute('canvas');
    notify('success', `已在画布上创建 ${usable.length} 个待答节点${skipped > 0 ? `（跳过 ${skipped} 条缺字段的假设）` : ''}；发送前不会问 dsh。`);
  };
  const boundary = '只读账本 · 数据来自 registry；写操作在 Research Lab/CLI 的人工门后。supported 是预先声明的统计判定，不是因果证明；假设账本不替代因果识别。';

  const handoffMatchesDetail = runHandoff !== null && detail !== null
    && detail.hypothesis.hypothesis_id === runHandoff.hypothesisId;
  const target = runHandoff === null ? null : handoffTarget(runHandoff, detail);
  const handoffUnresolved = runHandoff !== null
    && selectedId === runHandoff.hypothesisId
    && target !== null
    && (
      target.state === 'not_recorded'
      || (target.state === 'missing'
        && (detail !== null || isMissingHypothesisError(detailError)))
    );

  const exportRunRecord = async () => {
    if (runHandoff === null) return;
    try {
      const payload = await fetchRunRecord(runHandoff.runToken);
      downloadJson(`${runHandoff.runId}.record.json`, stripComposite(payload));
      notify('success', 'run record 已导出；复合分不会进入导出。');
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    }
  };

  const renderHandoffUnresolved = () => {
    if (runHandoff === null || target === null) return null;
    const unrecorded = target.state === 'not_recorded';
    return (
      <article className="wb-hyp-detail wb-hyp-missing" data-hyp-source-missing="">
        <header className="wb-hyp-detail-head">
          <div>
            <div className="wb-index-kicker">假设账本 · 来源 run 交接</div>
            <h2 data-hyp-source-missing-notice="">{handoffNotice(runHandoff, target)}</h2>
            <p data-hyp-source-missing-revision="">
              {revisionLabel(runHandoff)} · run {runHandoff.runId}
            </p>
          </div>
        </header>
        <div className="wb-hyp-banner" data-hypothesis-readonly-banner="">
          {unrecorded
            ? 'run 记录没有记录 selected revision；账本无法据此定位条目。这里不补造 revision、不改判，也不回退到列表顶部。'
            : 'run 记录可读，但该 revision 在账本里不可读。这里不补造条目、不改判，也不回退到列表顶部。'}
        </div>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => { void exportRunRecord(); }}
          data-hyp-export-run-record=""
        >
          <Icon name="file" />export run record
        </button>
      </article>
    );
  };

  const renderHandoffBar = () => {
    if (runHandoff === null || !handoffMatchesDetail) return null;
    const decisionSource = decisionSourceFor(runHandoff);
    return (
      <div className="wb-hyp-handoff" data-hyp-handoff="">
        <nav className="wb-hyp-breadcrumb" aria-label="来源 run" data-hyp-run-breadcrumb="">
          <Icon name="link" />
          <span>{breadcrumbFor(runHandoff)}</span>
          <span className="wb-hyp-readonly" data-hyp-breadcrumb-origin="">
            selection_origin={runHandoff.selectionOrigin ?? 'not_recorded'}
          </span>
        </nav>
        <div
          className="wb-hyp-source-run"
          data-hyp-source-run=""
          data-decision-source={decisionSource}
        >
          <div className="wb-hyp-source-run-body">
            <strong>source run</strong>
            <code>{runHandoff.runId}</code>
            {decisionSource === 'search_selection' ? (
              <span>decision_source=search_selection · {revisionLabel(runHandoff)}</span>
            ) : decisionSource === 'demo' ? (
              <span>selection_origin=demo · 非搜索选中；不伪造 search_run_id</span>
            ) : (
              <span>selection_origin=not_recorded · 不声明 decision_source</span>
            )}
          </div>
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => focusRun(runHandoff.runToken)}
            data-hyp-source-run-back=""
          >
            <Icon name="chevron-left" />返回 run detail
          </button>
        </div>
      </div>
    );
  };

  const renderDefenseAvailability = () => (
    <div data-defense-availability={defenseRead.cause ?? 'available'}>
      {defenseRead.cause === null ? null : <AbsenceNote cause={defenseRead.cause} subject="Defense 来源标签" owner="宿主 defense 读取服务 / 运维" onRetry={() => setDefenseRetry(value => value + 1)} />}
      <p data-defense-source="">{defenseReadText(defenseRead, defenseSource)}</p>
      <span data-defense-read-asof="">{defenseRead.asOf ?? '读取中'}</span>
    </div>
  );

  const renderHumanDecisionReadout = () => (
    <>
      <div className="wb-hyp-readonly" role="status" aria-live="polite" data-human-decision-state={hostDecision.key === hostKey ? hostDecision.state : 'loading'}>
        {hostDecision.key !== hostKey || hostDecision.state === 'loading' ? '正在读取主机记录…'
          : hostDecision.state === 'recorded' ? '已读取主机记录；本地署名未经身份验证。'
            : hostDecision.state === 'ready' ? '主机尚无记录；本地署名未经身份验证。'
              : hostDecision.state === 'submitting' ? '正在保存并独立读回…'
                : hostDecision.state === 'conflict' ? '已有新的主机记录；请核对当前决定后明确准备新请求。'
                  : hostDecision.state === 'rejected' ? `主机明确拒绝了原请求（${hostDecision.error ?? '无效请求'}）；请准备修改后再次提交。`
                    : hostDecision.state === 'draft_unavailable' ? '草稿无法安全保存；原请求仍保留，请检查本地存储后重试。'
                  : hostDecision.state === 'retry_ready' ? '未找到原请求的记录；可以明确重试同一请求。'
                    : hostDecision.state === 'mismatch' ? '读回内容与原请求或凭证不符；请求保留，不能重试或覆盖。'
                      : hostDecision.state === 'recorded_pending' ? '已核实记录，但待处理请求无法清理；暂时不能提交新请求。'
                        : hostDecision.state === 'pending' ? '保存结果尚未核实；已保留请求，请重新读取。'
                          : '记录或本地存储不可用；不能安全发送，请检查后重新读取。'}
      </div>
      {hostDecision.key === hostKey && hostDecision.event ? <div className="wb-hyp-readonly" data-human-decision-receipt={hostDecision.event.receipt} data-human-decision-verified-receipt={hostDecision.event.receipt}>{hostDecision.event.event_id === hostDecision.head ? '已核实的最新记录' : '已核实的历史记录（当前记录已变化）'} · receipt {hostDecision.event.receipt} · {hostDecision.event.event_id} · {hostDecision.event.hypothesis_id} r{hostDecision.event.revision} · {hostDecision.event.dataset_version}</div> : null}
      {hostDecision.key === hostKey && hostDecision.request ? <div className="wb-hyp-readonly" data-human-decision-pending={hostDecision.request.request_id}>
        待处理请求 {hostDecision.request.request_id} · {'kind' in hostDecision.request ? hostDecision.request.kind : 'decision'} · operator {hostDecision.request.operator}
        {'decision' in hostDecision.request ? ` · ${hostDecision.request.decision} · 理由 ${hostDecision.request.reason} · budget ${hostDecision.request.budget} · override ${hostDecision.request.override_reason ?? '无'}` : ''}
        {'change_reason' in hostDecision.request ? ` · 变更理由 ${hostDecision.request.change_reason}` : ''}
      </div> : null}
      {hostDecision.key === hostKey && ['pending', 'retry_ready', 'conflict', 'rejected', 'draft_unavailable', 'mismatch', 'unavailable', 'recorded_pending'].includes(hostDecision.state) ? <div className="wb-hyp-actions">
        <button type="button" className="wb-toolbar-btn" data-human-decision-reconcile="" onClick={() => void recoverHostDecision('reconcile')}>重新读取</button>
        {!historicalReading && hostDecision.state === 'retry_ready' ? <button type="button" className="wb-toolbar-btn" data-human-decision-retry="" onClick={() => void recoverHostDecision('retry')}>重试原请求</button> : null}
        {!historicalReading && ['conflict', 'rejected', 'draft_unavailable'].includes(hostDecision.state) ? <button type="button" className="wb-toolbar-btn" data-human-decision-prepare-new="" onClick={() => void recoverHostDecision('prepare')}>核对后准备新请求</button> : null}
      </div> : null}
      {hostDecision.key === hostKey && ['ready', 'recorded', 'pending', 'retry_ready', 'conflict', 'rejected', 'draft_unavailable', 'mismatch', 'recorded_pending'].includes(hostDecision.state) ? (
        <div data-human-decision-history="">
          <div className="wb-hyp-readonly" data-human-decision-head={hostDecision.head ?? 'none'}>最新记录：{hostDecision.head ?? '无'}</div>
          <div className="wb-hyp-readonly" data-human-decision-current={hostDecision.current?.event_id ?? 'none'}>
            当前决定：{hostDecision.current?.request && 'decision' in hostDecision.current.request ? hostDecision.current.request.decision : '无'}
            {hostDecision.current ? ` · ${hostDecision.current.event_id}` : ''}
          </div>
          <ol>
            {hostDecision.events.map((event) => (
              <li key={event.event_id} data-human-decision-history-event={event.event_id}>
                seq {event.sequence} · {event.kind} · {event.request && 'decision' in event.request ? event.request.decision : '撤回'}
                {event.request && 'reason' in event.request ? ` · 理由 ${event.request.reason}` : ''}
                {event.request && 'change_reason' in event.request ? ` · 变更理由 ${event.request.change_reason}` : ''}
                {event.request && 'override_reason' in event.request && event.request.override_reason ? ` · override ${event.request.override_reason}` : ''}
                {event.request ? ` · operator ${event.request.operator}（未验证）` : ''} · receipt {event.receipt}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </>
  );

  const renderDefenseCard = () => {
    if (detail === null) return null;
    if (defense === null) {
      return historicalReading && hostTarget ? (
        <Section title="历史版本的人类决定记录" open dataName="human-decision-history">
          <p className="wb-hyp-readonly" data-human-decision-historical="">历史版本只读：当前科学快照不足以支持新增决定、更正或撤回。</p>
          {renderHumanDecisionReadout()}
        </Section>
      ) : null;
    }
    const rediscovery = defense.rediscovery;
    return (
      <Section title="Defense card" open dataName="defense">
        {renderDefenseAvailability()}
        <div
          className="wb-hyp-defense"
          data-defense-card=""
          data-defense-vanished={defense.vanished === true ? 'true' : defense.vanished === false ? 'false' : 'not_recorded'}
          data-defense-stale={defense.stale ? 'true' : 'false'}
          data-defense-alternative-status={defense.alternativeStatus}
        >
          <dl className="wb-hyp-kv" data-defense-labels="">
            <dt>claim_level</dt><dd>{value(defense.claimLevel)}</dd>
            <dt>claim_scope</dt><dd>{value(defense.claimScope)}</dd>
            <dt>evidence_level</dt><dd>{value(defense.evidenceLevel)}</dd>
            <dt>cross_condition_status</dt><dd>{value(defense.crossConditionStatus)}</dd>
            <dt>status</dt><dd data-defense-status="">{defense.status}</dd>
          </dl>

          {defense.vanished === true ? (
            <div className="wb-hyp-banner is-bad" role="alert" data-defense-vanished-banner="">
              <strong>status=vanished</strong>
              <span>
                rediscovery {value(rediscovery?.rediscovered)} rediscovered / {value(rediscovery?.vanished)} vanished / {value(rediscovery?.reversed)} reversed
                {' · '}
                {lastDecision === null
                  ? '继续推进需要显式 override 理由。'
                  : '本地决定草稿已保存；没有 pipeline 回执；状态仍显示 vanished，不改写 hypothesis.status。'}
              </span>
            </div>
          ) : null}
          {defense.stale ? (
            <div className="wb-hyp-banner is-bad" data-defense-stale-banner="">
              <strong>stale</strong>
              <span>{value(defense.staleReason)}</span>
            </div>
          ) : null}

          <table className="wb-index-table wb-hyp-table" data-defense-task-table="">
            <thead>
              <tr>
                <th scope="col">task</th>
                <th scope="col">run/not_run</th>
                <th scope="col">effective n</th>
                <th scope="col">condition</th>
                <th scope="col">q</th>
                <th scope="col">outcome</th>
                <th scope="col">failure mode</th>
                <th scope="col">修订的阈值来源</th>
              </tr>
            </thead>
            <tbody>
              {defense.tasks.map((task) => (
                <tr key={task.taskType} data-defense-task={task.taskType} data-defense-task-status={task.status}>
                  <td>{task.label}<div className="wb-hyp-readonly">{task.taskType}</div></td>
                  <td>{task.status}</td>
                  <td className="wb-index-num">{value(task.n)}</td>
                  <td>{value(task.condition)}</td>
                  <td className="wb-index-num">{value(task.q)}</td>
                  <td>{value(task.outcome)}</td>
                  <td>{value(task.failureMode)}</td>
                  <td><ThresholdLabel raw={task.thresholdProvenance} /></td>
                </tr>
              ))}
            </tbody>
          </table>

          {defense.alternatives.length === 0 ? (
            <div className="wb-index-state" data-defense-alternatives="open">
              alternative=open · 没有记录可区分检验；不补造。
            </div>
          ) : (
            <table className="wb-index-table wb-hyp-table" data-defense-alternatives={defense.alternativeStatus}>
              <thead><tr><th scope="col">alternative</th><th scope="col">discriminating test</th><th scope="col">status</th><th scope="col">outcome</th></tr></thead>
              <tbody>
                {defense.alternatives.map((row, index) => (
                  <tr key={`${row.alternative}-${index}`} data-defense-alternative={index}>
                    <td>{row.alternative}</td>
                    <td>{value(row.discriminatingTest)}</td>
                    <td>{row.status}</td>
                    <td>{value(row.outcome)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div className="wb-hyp-decision" data-defense-decision="">
            <div className="wb-hyp-criteria-title">决定记录（不写 registry）</div>
            <div className="wb-hyp-decision-form">
              <label>
                <span>决定</span>
                <select
                  value={defenseChoice}
                  data-defense-decision-choice=""
                  onChange={(event) => setDefenseChoice(event.target.value as DefenseDecisionChoice)}
                >
                  {DECISION_CHOICES.map((choice) => (
                    <option key={choice} value={choice}>{DECISION_LABELS[choice]} · {choice}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>理由</span>
                <input value={defenseReason} data-defense-decision-reason="" onChange={(event) => setDefenseReason(event.target.value)} />
              </label>
              <label>
                <span>operator</span>
                <input value={defenseOperator} data-defense-decision-operator="" onChange={(event) => setDefenseOperator(event.target.value)} />
              </label>
              <label>
                <span>budget</span>
                <input
                  type="number"
                  min="0"
                  value={defenseBudget}
                  data-defense-decision-budget=""
                  onChange={(event) => setDefenseBudget(Number(event.target.value))}
                />
              </label>
              <label>
                <span>override 理由（已消失时必填）</span>
                <input value={defenseOverride} data-defense-override="" onChange={(event) => setDefenseOverride(event.target.value)} />
              </label>
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => void recordHostDecision()}
                disabled={hostDecision.key !== hostKey || !['ready', 'recorded'].includes(hostDecision.state) || hostDecision.current !== null}
                data-human-decision-save=""
              >
                保存到此工作站
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={recordDefenseDecision}
                data-defense-decision-record=""
              >
                记录决定（本地）
              </button>
            </div>
            {decisionValidation ? <div role="alert" className="wb-hyp-readonly" data-human-decision-validation="">{decisionValidation}</div> : null}
            {hostKey && draftErrorKey === hostKey ? <div role="alert" className="wb-hyp-readonly" data-human-decision-draft-error="">草稿未能保存在浏览器中；请检查本地存储。</div> : null}
            <div className="wb-hyp-decision-form">
              <label>
                <span>更正 / 撤回理由</span>
                <input value={decisionChangeReason} data-human-decision-change-reason="" onChange={(event) => setDecisionChangeReason(event.target.value)} />
              </label>
              <button type="button" className="wb-toolbar-btn" data-human-decision-correct=""
                disabled={hostDecision.key !== hostKey || hostDecision.state !== 'recorded' || hostDecision.current === null}
                onClick={() => void recordHostDecision('correction')}>更正当前决定</button>
              <button type="button" className="wb-toolbar-btn" data-human-decision-withdraw=""
                disabled={hostDecision.key !== hostKey || hostDecision.state !== 'recorded' || hostDecision.current === null}
                onClick={() => void recordHostDecision('withdrawal')}>撤回当前决定</button>
            </div>
            {renderHumanDecisionReadout()}
            <div className="wb-hyp-readonly" data-defense-last-decision={lastDecision === null ? 'none' : lastDecision.decision}>
              {lastDecision === null
                ? '本地没有记录。'
                : `last decision · ${lastDecision.decision} · ${lastDecision.reason} · operator ${lastDecision.operator} · budget ${lastDecision.budget} · ${lastDecision.decidedAt}`}
            </div>
            {decisionNote ? <div className="wb-hyp-readonly" data-defense-decision-note="">{decisionNote}</div> : null}
            <div className="wb-hyp-actions">
              <button type="button" className="wb-toolbar-btn" onClick={() => window.print()} data-defense-print="">
                <Icon name="file" />打印 A4
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                disabled={lastDecision === null}
                onClick={() => exportDefenseDecision('json')}
                data-defense-export-json=""
              >
                导出本地决定草稿 JSON
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                disabled={lastDecision === null}
                onClick={() => exportDefenseDecision('csv')}
                data-defense-export-csv=""
              >
                导出本地决定草稿 CSV
              </button>
            </div>
            <div className="wb-hyp-section-note">
              本地决定草稿只保存在本机浏览器；没有 pipeline 回执；不改 hypothesis.status 或 selection_outcome，也不写 registry。stale 或 vanished 仍然可见。
            </div>
          </div>
        </div>
      </Section>
    );
  };

  const renderResearchActions = () => {
    if (!detail) return null;
    const disabled = false;
    return (
      <div className="wb-hyp-actions">
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => { void copyText(`${copyHypothesisReference(detail)}\n\n${scientificText}`, '假设引用'); }}
          data-hypothesis-copy-reference=""
        >
          <Icon name="copy-clipboard" />复制假设引用
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          onClick={() => { void copyText(prompt, '复核 prompt'); }}
          data-hypothesis-copy-prompt=""
        >
          <Icon name="file" />复制复核 prompt
        </button>
        {researchState === 'installed' ? (
          <div className="wb-hyp-actions">
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            disabled={disabled}
            data-hypothesis-research-lab="installed"
            onClick={() => {
              void startResearchLabDraft(prompt).then((opened) => {
                if (opened) {
                  setResearchNote('已预填到 Research Lab 草稿；尚未发送，请自行确认后发送。');
                } else {
                  setResearchNote('已复制复核 prompt；当前客户端没有 Research Lab 草稿能力，请在新会话中选择 research preset 后粘贴。');
                  void copyText(prompt, '复核 prompt');
                }
              });
            }}
          >
            在 Research Lab 中复核
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={disabled}
            data-hypothesis-propose=""
            title="让 Research Lab 起草一次修订；默认不加 --apply"
            onClick={() => {
              void startResearchLabDraft(proposal).then((opened) => {
                if (opened) {
                  setResearchNote('已预填到 Research Lab 草稿；尚未发送。写 r+1 需要你在确认后追加 --apply。');
                } else {
                  setResearchNote('已复制提议 prompt 与命令；当前客户端没有 Research Lab 草稿能力，请在新会话中选择 research preset 后粘贴。');
                  void copyText(proposal, '提议 prompt');
                }
              });
            }}
          >
            让 Research Lab 提议修订
          </button>
          </div>
        ) : null}
        <div className="wb-hyp-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={disabled || question === null}
            title={question === null ? '缺少 pair 或 condition，无法组成验证问题' : '在画布上建一个待答节点；发送前不会问 dsh'}
            data-hypothesis-add-canvas=""
            onClick={() => {
              if (detail === null) return;
              addToCanvas([{ id: detail.hypothesis.hypothesis_id, question }]);
            }}
          >
            <Icon name="spark" />加入画布
          </button>
        </div>
        {researchState === 'not_installed' ? (
          <span className="wb-hyp-readonly" data-hypothesis-research-lab="not_installed">
            Research Lab 未安装。安装是一次人工批准的 preset bundle 安装；本页不提供安装按钮。
          </span>
        ) : null}
        {researchState === 'unknown' ? (
          <span className="wb-hyp-readonly" data-hypothesis-research-lab="unknown">
            无法确认 Research Lab 安装状态；只能复制 prompt。
          </span>
        ) : null}
        {researchState === 'broken' ? (
          <span className="wb-hyp-readonly is-bad" data-hypothesis-research-lab="broken">
            Research Lab 安装损坏：{researchStatus?.broken}
          </span>
        ) : null}
        {researchNote ? <span className="wb-hyp-readonly" data-hypothesis-research-note="">{researchNote}</span> : null}
      </div>
    );
  };

  const renderDetail = () => {
    if (detailLoading) return <div className="wb-index-state" data-hypothesis-loading="">读取假设详情…</div>;
    if (handoffUnresolved) return renderHandoffUnresolved();
    if (revisionUnrecorded && selectedId) return (
      <article className="wb-hyp-detail wb-hyp-missing" data-hyp-source-missing="">
        <h2>{selectedId} · selected revision not_recorded</h2>
        <p>来源选择没有记录 revision；保留此选择，不能用当前版本的统计替代。</p>
        <button type="button" className="wb-toolbar-btn" onClick={() => selectRow(selectedId)}>查看当前版本</button>
        <button type="button" className="wb-toolbar-btn" onClick={() => { setSelectedId(null); setSelectedRevision(null); setRevisionUnrecorded(false); setDetail(null); clearRunHandoff(); }}>返回列表</button>
      </article>
    );
    if (detailError) {
      return (
        <div className="wb-index-warning" role="alert" data-hypothesis-error="">
          假设详情读取失败：{detailError}
          <button type="button" className="wb-toolbar-btn" onClick={() => selectedId && openDetail(selectedId, null, selectedRevision)}>重试</button>
          <button type="button" className="wb-toolbar-btn" onClick={() => { setSelectedId(null); setSelectedRevision(null); setDetail(null); clearRunHandoff(); }}>返回列表</button>
        </div>
      );
    }
    if (!detail) return null;
    const hypothesis = detail.hypothesis;
    if (historicalReading) {
      const recorded = detail.revisions?.find(entry => entry.revision === defenseRevision);
      return <article className="wb-hyp-detail" data-hypothesis-detail={hypothesis.hypothesis_id} data-historical-unavailable="1">
        <header className="wb-hyp-detail-head"><div>
          <h2>{hypothesis.hypothesis_id} · r{defenseRevision}</h2>
          <p>历史版本阅读 · 对象 dataset {hypothesis.dataset_version ?? 'not_recorded'}</p>
        </div></header>
        {renderHandoffBar()}
        <div className="wb-hyp-banner">当前接口没有此版本的完整统计快照。保留所选 r{defenseRevision}；当前 r{hypothesis.current_revision} 的统计不适用于这次历史阅读。</div>
        {recorded ? <section><h3>r{defenseRevision} 已记录的修订信息</h3><p>{recorded.claim ?? 'claim not_recorded'}</p><pre className="wb-hyp-pre">{JSON.stringify(recorded.decision_spec ?? null, null, 2)}</pre></section> : <AbsenceNote cause="missing_object" subject={`r${defenseRevision} 修订信息`} owner="假设账本" />}
        {renderDefenseAvailability()}
        {currentDefensePayload ? <section data-historical-labels=""><h3>r{defenseRevision} 来源标签</h3><pre className="wb-hyp-pre">{JSON.stringify(currentDefensePayload.labels, null, 2)}</pre><p>来源 {currentDefensePayload.source ?? 'not_recorded'}；只适用于此版本，不代表完整统计快照。</p></section> : <p>此版本的来源标签尚未读到。</p>}
        {renderDefenseCard()}
        <ArtifactReferencesPanel detail={detail} historical revision={defenseRevision} />
        <IdentityAttestationsPanel detail={detail} historical revision={defenseRevision} />
        <ClaimContextPanel detail={detail} historical revision={defenseRevision} />
        <button type="button" className="wb-toolbar-btn" onClick={() => selectRow(hypothesis.hypothesis_id)}>查看当前 r{hypothesis.current_revision}</button>
        <button type="button" className="wb-toolbar-btn" onClick={() => { setSelectedId(null); setSelectedRevision(null); setDetail(null); clearRunHandoff(); }}>返回列表</button>
      </article>;
    }
    const revisions = detail.revisions ?? [];
    const comparison = detail.revision_comparison;
    const current = detail.current_revision;
    const evidence = detail.evidence ?? [];
    const investigations = detail.investigations ?? [];
    const credit = detail.credit ?? { summary: [], entries: [] };
    const rediscovery = detail.rediscovery ?? [];
    const familyQ = detail.family_q;
    // Ticket 03: the header pill carries the same q limit as the strip, so the
    // printed first screen never shows an unqualified success.
    const evidenceFacts = evidenceStrip(detail);
    return (
      <article className="wb-hyp-detail" data-hypothesis-detail={hypothesis.hypothesis_id}>
        <header className="wb-hyp-detail-head">
          <div>
            <div className="wb-index-kicker">假设账本 · 只读</div>
            <h2>{hypothesis.title ?? hypothesis.claim ?? 'claim not_recorded'}</h2>
            <p>
              {hypothesis.hypothesis_id} · r{value(hypothesis.current_revision)} ·
              dataset {value(hypothesis.dataset_version)} · <StatusPill status={hypothesis.status} error={hypothesis.status_error} qStatus={evidenceFacts.status.qStatus} />
            </p>
          </div>
          <div className="wb-hyp-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { setSelectedId(null); setSelectedRevision(null); setDetail(null); clearRunHandoff(); }}
              data-hypothesis-back=""
            >
              <Icon name="chevron-left" />返回列表
            </button>
            {renderResearchActions()}
          </div>
        </header>
        {renderHandoffBar()}
        <div className="wb-hyp-banner" data-hypothesis-freshness={currentDataset === null || hypothesis.dataset_version == null ? 'unchecked' : currentDataset === hypothesis.dataset_version ? 'current' : 'version_mismatch'}>
          对象 dataset {hypothesis.dataset_version ?? 'not_recorded'} · 当前 dataset {currentDataset ?? '读取不可用'} ·
          {currentDataset === null || hypothesis.dataset_version == null
            ? ' freshness unchecked · 只有对象与当前 dataset 均已知时才能判定新旧。'
            : currentDataset === hypothesis.dataset_version ? ' current' : ' version_mismatch'}
          {currentDataset === null ? <button type="button" className="wb-toolbar-btn" onClick={() => setStoryRetry(value => value + 1)}>重试版本读取</button> : null}
        </div>
        <div className="wb-hyp-banner" data-hypothesis-readonly-banner="">{boundary}</div>

        <EvidenceStatusStrip detail={detail} {...readingOptions} />

        {story === null ? null : (
          <Section title="五跳来源" open dataName="story">
            <div className="wb-hyp-story" data-hypothesis-story="" data-story-broken={story.broken ? 'true' : 'false'} data-story-dataset={story.datasetVersion ?? 'not_recorded'} data-story-revision={story.revision === null ? 'not_recorded' : `r${story.revision}`}>
              <p className="wb-hyp-story-asof" data-story-asof="">
                as of {story.datasetVersion ?? 'not_recorded'} · r{story.revision ?? 'not_recorded'}；来源读取于 {story.read.asOf ?? '读取中'}。
              </p>
              {story.read.cause === null ? null : (
                <div data-story-availability={story.read.cause}>
                  <AbsenceNote cause={story.read.cause} subject="运行来源" owner="宿主运行目录 / 运维" onRetry={() => setStoryRetry(value => value + 1)} />
                </div>
              )}
              <ol className="wb-hyp-story-hops">
                {story.hops.map((hop) => (
                  <li
                    key={hop.id}
                    className={`wb-hyp-story-hop${hop.value === null ? ' is-missing' : ''}${hop.verified ? ' is-verified' : ''}`}
                    data-hop={hop.id}
                    data-hop-missing={hop.value === null ? 'true' : 'false'}
                    data-hop-verified={hop.verified ? 'true' : 'false'}
                  >
                    <span className="wb-hyp-story-label">{hop.label}</span>
                    {hop.value === null ? (
                      <span className="wb-hyp-story-value" data-hop-value="">{hop.unavailable && story.read.cause !== null ? absenceFor(story.read.cause).word : 'not_recorded'}</span>
                    ) : (hop.id === 'evidence' ? (
                      <button type="button" className="wb-link-btn" data-hop-value="" onClick={() => setRoute('evidence')}>{hop.value}</button>
                    ) : (hop.id !== 'hypothesis' && story.runToken !== null ? (
                      <button type="button" className="wb-link-btn" data-hop-value="" onClick={() => focusStoryRun(story.runToken as string)}>{hop.value}</button>
                    ) : (
                      <span className="wb-hyp-story-value" data-hop-value="">{hop.value}</span>
                    )))}
                    <span className="wb-hyp-story-owner">{hop.value === null ? hop.owner : ''}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="wb-hyp-actions">
              <button
                type="button"
                className="wb-toolbar-btn"
                data-hypothesis-frozen-page=""
                onClick={() => {
                  if (detail === null) return;
                  const page = frozenPageHtml(detail, story, defense, new Date().toISOString(), storyReading);
                  const url = URL.createObjectURL(new Blob([page.html], { type: 'text/html' }));
                  const anchor = document.createElement('a');
                  anchor.href = url;
                  anchor.download = page.filename;
                  anchor.click();
                  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
                }}
              >
                <Icon name="file" />导出冻结页
              </button>
              <span className="wb-hyp-readonly">
                {story.broken ? '来源不完整或不可读：导出为不可引用的内部阅读页，并保留读取状态。' : '五跳齐全；可离线打开。'}
              </span>
            </div>
          </Section>
        )}

        {renderDefenseCard()}

        <ArtifactReferencesPanel detail={detail} revision={defenseRevision} />
        <IdentityAttestationsPanel detail={detail} revision={defenseRevision} />
        <ClaimContextPanel detail={detail} revision={defenseRevision} />

        {/* section:package (tickets 04-06) */}
        {/* section:provenance (ticket 07) */}
        <ProvenanceStrip detail={detail} />
        {/* section:holdout (ticket 14) */}
        <HoldoutPanel detail={detail} />

        <Section title="Claim 与 Uncertainty" open dataName="claim">
          <dl className="wb-hyp-kv">
            <dt>claim</dt><dd>{value(hypothesis.claim)}</dd>
            <dt>uncertainty</dt><dd>{value(hypothesis.uncertainty)}</dd>
            <dt>pair</dt><dd>{value(detail.pair?.src?.label)}（{value(detail.pair?.src?.type)}:{value(detail.pair?.src?.id)}） → {value(detail.pair?.dst?.label)}（{value(detail.pair?.dst?.type)}:{value(detail.pair?.dst?.id)}）</dd>
            <dt>condition</dt><dd>{conditionShape(detail.condition).label}</dd>
            <dt>dataset</dt><dd>{value(detail.dataset_version)} · {value(detail.dataset_relation)}</dd>
          </dl>
        </Section>

        <Section title="Decision spec" open dataName="decision-spec">
          <pre className="wb-hyp-pre" tabIndex={0}>{JSON.stringify(current?.decision_spec ?? null, null, 2)}</pre>
        </Section>

        <Section title="判据与 decision_rule 原文" open dataName="criteria">
          <CriteriaBlock criteria={detail.criteria} />
          <div className="wb-hyp-section-note">结构化 spec 是实际执行参数；原文只作审阅材料。</div>
          <pre className="wb-hyp-pre" tabIndex={0}>{value(detail.decision_rule?.text)}</pre>
          <div className="wb-hyp-section-note">revision author：{value(detail.decision_rule?.author)}（这是 revision 来源标签，不是认证身份）</div>
        </Section>

        <Section title="Alternatives" dataName="alternatives">
          <table className="wb-index-table wb-hyp-table">
            <thead><tr><th scope="col">alternative</th><th scope="col">test</th><th scope="col">状态</th><th scope="col">outcome</th><th scope="col">failure mode</th><th scope="col">调查数</th></tr></thead>
            <tbody>
              {(detail.alternatives ?? []).map((alternative, index) => (
                <tr key={`${alternative.alternative}-${index}`} data-alternative={alternative.test}>
                  <td>{value(alternative.alternative)}</td>
                  <td>{value(alternative.test)}</td>
                  <td>{alternative.test_status === 'failed' ? '运行失败' : alternative.test_status === 'ran' ? '已运行' : '未运行'}</td>
                  <td>{value(alternative.outcome)}</td>
                  <td>{value(alternative.failure_mode)}</td>
                  <td className="wb-index-num">{value(alternative.test_count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="证据引用与假设家族 q" dataName="evidence">
          <div className="wb-hyp-section-note" data-family-q-note="">
            假设家族 q（来自调查，不是边级校正）：{familyQ
              ? `${value(familyQ.value)} · batch ${value(familyQ.batch)} · family ${value(familyQ.family_size)} · ${value(familyQ.task_type)}`
              : 'not_recorded'}
          </div>
          <table className="wb-index-table wb-hyp-table">
            <thead><tr><th scope="col">edge</th><th scope="col">实体对</th><th scope="col">统计量</th><th scope="col">estimate</th><th scope="col">p_adj</th><th scope="col">n_eff</th><th scope="col">confidence</th><th scope="col">状态</th></tr></thead>
            <tbody>
              {evidence.map((item, index) => (
                <tr key={`${item.edge_id}-${index}`} data-evidence-ref={item.edge_id ?? index} data-evidence-found={item.found ? 'true' : 'false'}>
                  <td className="wb-index-project">{value(item.edge_id)}</td>
                  <td>{item.found ? `${value(item.src?.label)}（${value(item.src?.id)}） → ${value(item.dst?.label)}（${value(item.dst?.id)}）` : value(item.recorded?.edge_id)}</td>
                  <td>{value(item.stat_name)}</td>
                  <td className="wb-index-num">{value(item.stat_value)}</td>
                  <td className="wb-index-num">{value(item.p_adj)}</td>
                  <td className="wb-index-num">{value(item.n_eff)}</td>
                  <td>{value(item.confidence?.level)}</td>
                  <td>{item.found ? '已解析' : value(item.reason)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Investigations 与 run 历史" open dataName="investigations">
          <InvestigationTable investigations={investigations} />
        </Section>

        <Section title="Credit（确定性信用记账）" dataName="credit">
          <table className="wb-index-table wb-hyp-table">
            <thead><tr><th scope="col">contribution</th><th scope="col">mean credit</th><th scope="col">次数</th></tr></thead>
            <tbody>
              {(credit.summary ?? []).map((entry) => (
                <tr key={entry.contribution_type}>
                  <td>{entry.contribution_type}</td>
                  <td className="wb-index-num">{value(entry.mean_credit)}</td>
                  <td className="wb-index-num">{value(entry.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="wb-index-table wb-hyp-table">
            <thead><tr><th scope="col">revision</th><th scope="col">contribution</th><th scope="col">credit</th><th scope="col">reason</th><th scope="col">改判记录</th></tr></thead>
            <tbody>
              {(credit.entries ?? []).map((entry, index) => (
                <tr key={`${entry.revision}-${entry.contribution_type}-${index}`}>
                  <td>r{value(entry.revision)}</td>
                  <td>{entry.contribution_type}</td>
                  <td className="wb-index-num">{value(entry.credit)}</td>
                  <td>{value(entry.reason)}</td>
                  <td>{entry.recorded_status_changed === true ? '记录的改判' : entry.recorded_status_changed === false ? '记录的未改判' : '未记录'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Revision 历史与 diff" open dataName="revisions">
          <table className="wb-index-table wb-hyp-table">
            <thead><tr><th scope="col">revision</th><th scope="col">derived status</th><th scope="col">改判来源</th><th scope="col">author</th><th scope="col">created</th></tr></thead>
            <tbody>
              {revisions.map((revision) => {
                const isHandoffRevision = runHandoff !== null
                  && revision.revision === runHandoff.revision;
                return (
                <tr
                  key={revision.revision}
                  data-revision={revision.revision}
                  data-handoff-revision={isHandoffRevision ? 'true' : 'false'}
                  className={isHandoffRevision ? 'is-handoff-revision' : undefined}
                >
                  <td>r{revision.revision}</td>
                  <td><StatusPill status={revision.derived_status} /></td>
                  <td>{revision.changed_source === 'recorded' ? '记录的改判' : revision.changed_source === 'derived' ? '推导的改判' : '无可比判定'}</td>
                  <td>{value(revision.author)}</td>
                  <td>{value(revision.created_at)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
          <div className="wb-hyp-compare">
            <label>从 r<select value={compareFrom ?? ''} data-revision-from="" onChange={(event) => setCompareFrom(Number(event.target.value))}>
              {revisions.map((revision) => <option key={revision.revision} value={revision.revision}>{revision.revision}</option>)}
            </select></label>
            <label>到 r<select value={compareTo ?? ''} data-revision-to="" onChange={(event) => setCompareTo(Number(event.target.value))}>
              {revisions.map((revision) => <option key={revision.revision} value={revision.revision}>{revision.revision}</option>)}
            </select></label>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={compareFrom === null || compareTo === null || compareFrom === compareTo}
              data-revision-compare=""
              onClick={() => selectedId && openDetail(selectedId, { from: compareFrom!, to: compareTo! })}
            >
              比较所选 revision
            </button>
          </div>
          <DiffBlock diff={comparison?.diff ?? current?.diff ?? null} />
        </Section>

        <Section title="Rediscovery" dataName="rediscovery">
          {rediscovery.length === 0 ? (
            <div className="wb-index-state" data-rediscovery-empty="">尚无新数据集版本重发现记录。</div>
          ) : (
            <table className="wb-index-table wb-hyp-table">
              <thead><tr><th scope="col">from</th><th scope="col">to</th><th scope="col">result</th><th scope="col">old</th><th scope="col">new</th><th scope="col">failure mode</th></tr></thead>
              <tbody>
                {rediscovery.map((entry, index) => (
                  <tr key={`${entry.rediscovery_id}-${index}`}>
                    <td>{value(entry.from_version)}</td>
                    <td>{value(entry.to_version)}</td>
                    <td>{value(entry.result)}</td>
                    <td>{value(entry.old_status)}</td>
                    <td>{value(entry.new_status)}</td>
                    <td>{value(entry.failure_mode)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Provenance 与数据完整性" dataName="provenance-meta">
          <dl className="wb-hyp-kv">
            <dt>dataset version</dt><dd>{value(detail.dataset_version)}</dd>
            <dt>dataset relation</dt><dd>{value(detail.dataset_relation)}</dd>
            <dt>revision author</dt><dd>{value(current?.author)}</dd>
            <dt>created</dt><dd>{value(hypothesis.created_at)}</dd>
            <dt>updated</dt><dd>{value(hypothesis.updated_at)}</dd>
            <dt>data integrity</dt><dd>{(detail.data_integrity ?? []).map((item) => item.code).join(', ') || 'ok'}</dd>
          </dl>
        </Section>
      </article>
    );
  };

  const layout = width >= 1080 ? 'split' : 'stack';
  const showList = layout === 'split' || selectedId === null;
  const showDetail = layout === 'split' || selectedId !== null;

  const listItems = list?.items ?? [];
  const activeStatuses = new Set(statuses.map((status) => status as HypothesisStatus));
  // Fold the whole page first: a status filter must never leave half a pair on
  // screen, because that would re-create the silent canonical pick. The filter
  // keeps a row when any child matches and marks the children it excludes.
  const pairRows = sortPairRows(foldPairs(listItems), sortKey)
    .filter((row) => rowMatchesStatuses(row, activeStatuses));
  const visibleItems = sortHypothesisItems(
    listItems.filter((item) => activeStatuses.size === 0 || activeStatuses.has(hypothesisStatus(item))),
    sortKey,
  );
  // Ticket 04: the package unit is one metabolite axis per package, built from
  // the same folded (and filtered) pair rows the pair unit shows.
  const packageGroups = unit === 'package' ? packageCandidateGroups(pairRows) : [];
  const listEmpty = unit === 'pair'
    ? pairRows.length === 0
    : unit === 'package'
      ? packageGroups.length === 0
      : visibleItems.length === 0;

  const goalFilters = { pair, condition, dataset, scope, statuses };
  // The query identity changes during render, before the next load effect. An
  // older response must not authorize newly selected filters in that interval.
  const inheritedGoal = resolveHypothesisGoalScope(goalFilters, {
    queryKey: appliedQueryKey,
    result: list, pending: listLoading, error: listError,
    unappliedPair: (pair !== null || pairInputs.srcId.trim() !== '' || pairInputs.dstId.trim() !== '')
      && pair !== `${pairInputs.srcType}:${pairInputs.srcId.trim()}|${pairInputs.dstType}:${pairInputs.dstId.trim()}`,
  });

  return (
    <section ref={attach} className="wb-hyp" tabIndex={0} aria-label="假设账本" data-hypothesis-ledger="" data-hypothesis-layout={layout} data-hypothesis-width={Math.round(width)}>
      <header className="wb-hyp-head">
        <div>
          <div className="wb-index-kicker">假设账本</div>
          <h1>只读账本 · 数据来自 registry；写操作在 Research Lab/CLI 的人工门后</h1>
          <p data-hypothesis-scope="">
            {list ? `dataset ${value(list.dataset_version)} · ${list.total} 条假设 · ${list.dataset_versions.length} 个 dataset 版本` : '读取中…'}
          </p>
        </div>
        <div className="wb-hyp-head-actions">
          <HypothesisGoalEntry appliedScope={inheritedGoal.scope} scopeUnavailable={inheritedGoal.reason} />
          {runHandoff !== null ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { clearRunHandoff(); setSelectedId(null); }}
              data-hyp-clear-handoff=""
            >
              <Icon name="close" />清空来源 run
            </button>
          ) : null}
          <button type="button" className="wb-toolbar-btn" onClick={loadList} disabled={listLoading} data-hypothesis-refresh="">
            <Icon name="refresh" />{listLoading ? '读取中…' : '刷新'}
          </button>
        </div>
      </header>

      {showList ? (
        <div className="wb-hyp-list-pane" tabIndex={0} aria-label="假设列表" data-hypothesis-list-pane="">
          <div className="wb-hyp-filters">
            <fieldset className="wb-index-facet" data-hypothesis-facet="status">
              <legend>status</legend>
              {['supported', 'refuted', 'inconclusive', 'not_run'].map((status) => (
                <label key={status} className="wb-index-facet-option">
                  <input type="checkbox" checked={statuses.includes(status)} onChange={() => toggleStatus(status)} data-hypothesis-status-filter={status} />
                  <span>{HYPOTHESIS_STATUS_SHAPE[status as HypothesisStatus]} {HYPOTHESIS_STATUS_TEXT[status as HypothesisStatus]}</span>
                </label>
              ))}
            </fieldset>
            {/* Ticket 03: the label carries the limit; the filter does not. */}
            <p className="wb-hyp-q-legend" data-hypothesis-q-legend="">
              q 未记录的 supported/refuted 显示为「支持 (raw p, q not_recorded)」并失去成功色；
              这只是标签，不改 registry status，也不改筛选口径。
            </p>
            <label className="wb-index-filter">
              <span>condition</span>
              <select value={condition} data-hypothesis-condition="" onChange={(event) => { setOffset(0); setCondition(event.target.value); }}>
                <option value="">全部</option>
                <option value="ln">低氮（ln）</option>
                <option value="nn">正常氮（nn）</option>
                <option value="paired_response">配对响应</option>
              </select>
            </label>
            <label className="wb-index-filter">
              <span>dataset</span>
              <select value={scope === 'all' ? 'all' : dataset || 'current'} data-hypothesis-dataset="" onChange={(event) => {
                setOffset(0);
                if (event.target.value === 'all') { setScope('all'); setDataset(''); }
                else if (event.target.value === 'current') { setScope('current'); setDataset(''); }
                else { setScope('current'); setDataset(event.target.value); }
              }}>
                <option value="current">当前版本</option>
                <option value="all">全部版本</option>
                {(list?.dataset_versions ?? []).map((version) => <option key={version} value={version}>{version}</option>)}
              </select>
            </label>
            <div className="wb-hyp-pair" data-hypothesis-pair-filter="">
              <select aria-label="源实体类型" value={pairInputs.srcType} onChange={(event) => setPairInputs((current) => ({ ...current, srcType: event.target.value }))} data-pair-src-type="">
                {['gene', 'metabolite', 'microbe', 'root_trait', 'variant'].map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
              <input value={pairInputs.srcId} placeholder="src id" onChange={(event) => setPairInputs((current) => ({ ...current, srcId: event.target.value }))} data-pair-src-id="" />
              <span>→</span>
              <select aria-label="目标实体类型" value={pairInputs.dstType} onChange={(event) => setPairInputs((current) => ({ ...current, dstType: event.target.value }))} data-pair-dst-type="">
                {['gene', 'metabolite', 'microbe', 'root_trait', 'variant'].map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
              <input value={pairInputs.dstId} placeholder="dst id" onChange={(event) => setPairInputs((current) => ({ ...current, dstId: event.target.value }))} data-pair-dst-id="" />
              <button type="button" className="wb-toolbar-btn" onClick={applyPair} data-pair-apply="">应用配对</button>
            </div>
          </div>

          <div className="wb-pair-unitbar" data-hypothesis-unitbar="">
            <div className="wb-pair-switch" role="group" aria-label="账本单位" data-hypothesis-unit-switch-group="">
              <button
                type="button"
                className={`wb-pair-switch-btn${unit === 'pair' ? ' is-active' : ''}`}
                aria-pressed={unit === 'pair'}
                data-hypothesis-unit-switch="pair"
                onClick={() => chooseUnit('pair')}
              >
                配对
              </button>
              <button
                type="button"
                className={`wb-pair-switch-btn${unit === 'package' ? ' is-active' : ''}`}
                aria-pressed={unit === 'package'}
                data-hypothesis-unit-switch="package"
                onClick={() => chooseUnit('package')}
              >
                包
              </button>
              <button
                type="button"
                className={`wb-pair-switch-btn${unit === 'hypothesis' ? ' is-active' : ''}`}
                aria-pressed={unit === 'hypothesis'}
                data-hypothesis-unit-switch="hypothesis"
                onClick={() => chooseUnit('hypothesis')}
              >
                假设
              </button>
            </div>
            {/* The one visible sort key. It orders the selected unit and keeps
                every underlying number visible; there is no composite rank.
                The package unit has no sort key: its groups are ordered by id. */}
            {unit === 'package' ? null : (
              <label className="wb-pair-sort">
                <span>排序</span>
                <select
                  value={sortKey}
                  data-hypothesis-sort=""
                  onChange={(event) => setSortKey(event.target.value === 'floor_desc' ? 'floor_desc' : 'updated_desc')}
                >
                  <option value="updated_desc">{PAIR_SORT_TEXT.updated_desc}</option>
                  <option value="floor_desc">{PAIR_SORT_TEXT.floor_desc}</option>
                </select>
              </label>
            )}
            <span className="wb-hyp-readonly" data-hypothesis-unit={unit}>
              {unit === 'pair'
                ? '一行一个配对'
                : unit === 'package'
                  ? '一个代谢物轴一个包（本地组装）'
                  : '一行一条假设（旧视图）'}
            </span>
            {unit === 'pair' && statuses.length > 0 ? (
              <span className="wb-hyp-readonly" data-hypothesis-status-note="">
                status 筛选作用于已加载的这一页，只隐藏配对行、不拆分折叠；未命中的子假设仍会列出并标注。
              </span>
            ) : null}
          </div>

          {listError ? (
            <div className="wb-index-warning" role="alert" data-hypothesis-list-error="">
              假设列表读取失败：{listError}
              <button type="button" className="wb-toolbar-btn" onClick={loadList}>重试</button>
            </div>
          ) : null}
          {listLoading ? <div className="wb-index-state" data-hypothesis-list-loading="">读取假设列表…</div> : null}
          {!listLoading && list && listEmpty ? (
            <div className="wb-index-state" data-hypothesis-list-empty="">
              {unit === 'package'
                ? '当前页没有 gene↔metabolite 配对；包只从这类配对组装。'
                : statuses.length > 0 || condition || pair
                  ? '没有符合当前筛选的假设。'
                  : '当前 dataset 下还没有假设；可以切换到全部版本。'}
            </div>
          ) : null}
          {list && listItems.length > 0 && !listEmpty ? (
            <>
              {picked.length === 0 ? null : (
                <div className="wb-hyp-batch" data-hypothesis-batch="">
                  <span>已选 {picked.length} 条</span>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-hypothesis-add-canvas=""
                    onClick={() => addToCanvas(picked.map((id) => ({
                      id,
                      question: verificationQuestion(list.items.find((item) => item.hypothesis_id === id) ?? {}),
                    })))}
                  >
                    <Icon name="spark" />加入画布
                  </button>
                  <button type="button" className="wb-toolbar-btn" onClick={() => setPicked([])} data-hypothesis-batch-clear="">
                    清空选择
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    disabled={groupBusy}
                    onClick={() => { void exportGroupPack('internal'); }}
                    data-hypothesis-group-internal=""
                  >
                    导出内部草稿包
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    disabled={groupBusy}
                    title="任一假设缺链则拒绝导出"
                    onClick={() => { void exportGroupPack('citable'); }}
                    data-hypothesis-group-citable=""
                  >
                    导出可引用整组包
                  </button>
                  <span className="wb-hyp-readonly">只会创建待答节点，不会发送给 dsh。</span>
                </div>
              )}
              {unit === 'pair' ? (
                <PairLedgerList
                  rows={pairRows}
                  activeStatuses={activeStatuses}
                  picked={picked}
                  onTogglePick={togglePick}
                  onOpen={selectRow}
                />
              ) : unit === 'package' ? (
                <PackageAssemblyView groups={packageGroups} storage={browserStorage()} />
              ) : (
              <table className="wb-index-table wb-hyp-table" data-hypothesis-table="">
                <thead>
                  <tr>
                    <th scope="col">选择</th>
                    <th scope="col">status</th>
                    <th scope="col">claim</th>
                    <th scope="col">pair</th>
                    <th scope="col">condition</th>
                    <th scope="col">dataset</th>
                    <th scope="col">revision</th>
                    <th scope="col">主任务阈值来源</th>
                    <th scope="col">updated</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleItems.map((item: HypothesisListItem) => (
                    <tr
                      key={item.hypothesis_id}
                      data-hypothesis-row={item.hypothesis_id}
                      data-hypothesis-status-value={hypothesisStatus(item)}
                      tabIndex={0}
                      onClick={() => selectRow(item.hypothesis_id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') { event.preventDefault(); selectRow(item.hypothesis_id); }
                      }}
                    >
                      <td>
                        <input
                          type="checkbox"
                          checked={picked.includes(item.hypothesis_id)}
                          disabled={verificationQuestion(item) === null}
                          title={verificationQuestion(item) === null ? '缺少 pair 或 condition，无法组成验证问题' : '选中后可以加入画布'}
                          aria-label={`选择假设 ${item.hypothesis_id}`}
                          data-hypothesis-pick={item.hypothesis_id}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => togglePick(item.hypothesis_id)}
                        />
                      </td>
                      <td><StatusPill status={item.status} error={item.status_error} qStatus={itemQStatus(item)} /></td>
                      <td>{item.claim || item.title || 'claim not_recorded'}</td>
                      <td>{value(item.pair?.src?.label)}（{value(item.pair?.src?.id)}） → {value(item.pair?.dst?.label)}（{value(item.pair?.dst?.id)}）</td>
                      <td>{conditionShape(item.condition).label}</td>
                      <td>{value(item.dataset_version)}</td>
                      <td>r{value(item.current_revision)}{item.latest_decided_revision !== null && item.latest_decided_revision !== undefined && item.latest_decided_revision !== item.current_revision ? ` · 上一判定 r${item.latest_decided_revision} ${HYPOTHESIS_STATUS_TEXT[hypothesisStatus({ status: item.latest_decided_status })]}` : ''}</td>
                      <td><ThresholdLabel raw={item.threshold_provenance} /></td>
                      <td>{value(item.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              )}
              <nav className="wb-index-pagination" aria-label="假设分页" data-hypothesis-pagination="">
                <button type="button" className="wb-toolbar-btn" disabled={list.offset <= 0} onClick={() => setOffset(Math.max(0, offset - 50))}>上一页</button>
                <span>offset {list.offset} · total {list.total} · limit {list.limit}</span>
                <button type="button" className="wb-toolbar-btn" disabled={list.offset + list.limit >= list.total} onClick={() => setOffset(offset + 50)}>下一页</button>
              </nav>
            </>
          ) : null}
        </div>
      ) : null}

      {showDetail ? (
        <div className="wb-hyp-detail-pane" tabIndex={0} aria-label="假设详情">
          {selectedId === null ? (
            <div className="wb-index-state" data-hypothesis-no-selection="">
              {listLoading ? '正在读取账本记录…'
                : listError ? '账本记录未能读回，请重试后再选择记录。'
                : list && listEmpty ? inheritedGoal.scope
                  ? '当前列表没有可选记录。可沿用已应用的配对与条件准备本地研究，或新建独立假设草稿。'
                  : '当前列表没有可选记录。可新建独立假设草稿，或调整筛选。'
                : '选择一条假设查看 claim、判据、调查、credit 和 revision 历史。'}
            </div>
          ) : (
            renderDetail()
          )}
        </div>
      ) : null}
    </section>
  );
}
