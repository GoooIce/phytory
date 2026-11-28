// Ticket 04: the local package assembly view.
//
// It renders inside the `hypotheses` unit as the third unit
// (`pair | package | hypothesis`), never as a route. One metabolite group is
// one package axis; a human adds one to three genes from the gene↔metabolite
// pairs and the view states the package as `N genes / 1 metabolite axis` — no
// score, radar, percentage, support rate or composite rank. The only write is
// the local assembly map (`genieyumi.package.assembly.v1`); the registry has no
// package object and nothing here fetches or writes registry/server/policy
// state.
//
// Ticket 05 adds the two guards: a metabolite axis may only be assembled after
// its identity is confirmed (`ConditionIdentityGuards`), and a gene whose
// hypotheses are all `paired_response` never enters the `ln`-only package — it
// moves to the `下一季候选` shelf as `ln→nn response difference`.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PACKAGE_STATE_TEXT,
  addPackageGene,
  packageSelectionModel,
  probePackageStorage,
  readPackageRecordFor,
  readPackageSelection,
  removePackageGene,
  type PackageCandidateGene,
  type PackageCandidateGroup,
  type PackageRefusal,
  type PackageSelection,
  type PackageStorageState,
} from '../../lib/package/candidates.ts';
import {
  PACKAGE_GENES_MAX,
  conditionLabel,
  qStatusLabel,
  type PackageRecord,
} from '../../lib/package/record.ts';
import { conditionShape } from '../../lib/hypothesis/facts.ts';
import { getHypothesis } from '../../lib/hypothesis/client.ts';
import { artifactReferenceBinding } from '../../lib/hypothesis/human-records.ts';
import {
  identityFacts,
  packageGeneTasks,
  readLocalIdentity,
  type IdentityFacts,
  type LocalIdentity,
  type PackageGeneTask,
} from '../../lib/hypothesis/identity.ts';
import { itemQStatus, type HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import { ConditionIdentityGuards } from './ConditionIdentityGuards.tsx';
import { PackageDraftForm } from './PackageDraftForm.tsx';
import {
  ConditionChip,
  StatusPill,
  formatNumber,
  formatRevision,
  formatText,
} from './PairLedgerList.tsx';

/** The gene's hypotheses, each with its own floor, status and condition chip. */
function GeneFacts({ gene }: { gene: PackageCandidateGene }) {
  return (
    <div className="wb-package-gene-facts" data-package-gene-facts="">
      {gene.hypotheses.map((child) => (
        <div className="wb-package-child" key={child.hypothesis_id} data-package-child={child.hypothesis_id}>
          <span className="wb-package-child-id" data-package-child-id="">{child.hypothesis_id} · {formatRevision(child)}</span>
          <StatusPill status={child.status} error={child.status_error} qStatus={itemQStatus(child)} />
          <ConditionChip shape={conditionShape(child.condition)} />
          <span className="wb-package-child-num" data-package-child-floor="">floor {formatNumber(child.floor)}</span>
          <span className="wb-package-child-num" data-package-child-min-n="">min_n {formatNumber(child.min_n)}</span>
          <span className="wb-package-child-q" data-package-child-q={itemQStatus(child)}>
            {qStatusLabel(itemQStatus(child))}
          </span>
        </div>
      ))}
    </div>
  );
}

/** One task chip of a gene row; the words and shape are the evidence strip's. */
function GeneTaskChip({ task }: { task: PackageGeneTask }) {
  const classes = ['wb-package-gene-task'];
  if (task.shape === 'hatched') classes.push('is-hatched');
  if (task.hollow) classes.push('is-hollow');
  return (
    <span
      className={classes.join(' ')}
      data-package-gene-task={task.taskType}
      data-package-gene-task-state={task.state}
      data-shape={task.shape}
    >
      {task.text}
    </span>
  );
}

function GeneRow({
  group,
  gene,
  selected,
  disabled,
  tasks,
  identityBlocked,
  onAdd,
}: {
  group: PackageCandidateGroup;
  gene: PackageCandidateGene;
  selected: boolean;
  disabled: boolean;
  /** Only an assembled gene's own detail is fetched; a candidate page is unbounded. */
  tasks: PackageGeneTask[];
  /** True while the axis identity gate is blocked: the add button is refused. */
  identityBlocked: boolean;
  onAdd: (group: PackageCandidateGroup, gene: PackageCandidateGene) => void;
}) {
  return (
    <div
      className="wb-package-gene"
      data-package-gene={gene.geneId}
      data-package-gene-hypotheses={gene.hypotheses.length}
      data-package-gene-selected={selected ? 'true' : 'false'}
      data-package-gene-response-only={gene.responseOnly ? 'true' : 'false'}
    >
      <div className="wb-package-gene-head">
        <span className="wb-package-gene-id" data-package-gene-id="">{gene.geneId}</span>
        <span className="wb-package-gene-label">{gene.label === null ? 'label not_recorded' : gene.label}</span>
        <span className="wb-package-gene-count" data-package-gene-count="">×{gene.hypotheses.length}</span>
        <button
          type="button"
          className="wb-toolbar-btn wb-package-add"
          data-package-add={gene.geneId}
          data-package-add-blocked={identityBlocked ? 'identity' : undefined}
          disabled={disabled || identityBlocked}
          onClick={() => onAdd(group, gene)}
        >
          {selected ? '已选' : '加入'}
        </button>
      </div>
      <GeneFacts gene={gene} />
      {tasks.length === 0 ? null : (
        <div className="wb-package-gene-tasks" data-package-gene-tasks="">
          {tasks.map((task) => <GeneTaskChip key={task.taskType} task={task} />)}
        </div>
      )}
    </div>
  );
}

/**
 * The next-season shelf. A gene whose hypotheses are all `paired_response` is a
 * per-feature `ln→nn` difference, not an `ln` level, so it never joins the
 * `ln`-only package: it is listed apart with the named `MIXED_CONDITION`
 * refusal and a disabled add button.
 */
function PackageShelf({ genes }: { genes: PackageCandidateGene[] }) {
  if (genes.length === 0) return null;
  return (
    <div className="wb-package-shelf" data-package-shelf="">
      <div className="wb-package-shelf-head">
        <span className="wb-package-shelf-title">下一季候选</span>
        <span className="wb-package-shelf-label" data-package-shelf-label="">ln→nn response difference</span>
      </div>
      <p className="wb-package-shelf-note">
        这些基因的假设全是 ln→nn response difference，不是 ln level；本季 ln-only 包不收，留下一季。
      </p>
      {genes.map((gene) => (
        <div className="wb-package-shelf-gene" key={gene.geneId} data-package-shelf-gene={gene.geneId}>
          <span className="wb-package-gene-id">{gene.geneId}</span>
          <span className="wb-package-gene-label">{gene.label === null ? 'label not_recorded' : gene.label}</span>
          <ConditionChip shape={conditionShape('paired_response')} />
          <span className="wb-package-gene-count">×{gene.hypotheses.length}</span>
          <span className="wb-package-shelf-refusal" data-package-shelf-refusal="MIXED_CONDITION">
            MIXED_CONDITION · 不能进本季 ln-only 包
          </span>
          <button
            type="button"
            className="wb-toolbar-btn wb-package-add"
            data-package-shelf-add={gene.geneId}
            disabled
          >
            下一季
          </button>
        </div>
      ))}
    </div>
  );
}

function RecordFacts({ record }: { record: PackageRecord }) {
  const missing = record.identity.missing.length === 0 ? '' : ` · 缺失 ${record.identity.missing.join('、')}`;
  return (
    <dl className="wb-package-record-facts" data-package-record-facts="">
      <dt>local record</dt>
      <dd>{record.packageId} · {record.draftState}</dd>
      <dt>条件</dt>
      <dd>{conditionLabel(record.condition)}</dd>
      <dt>q 状态</dt>
      <dd data-package-record-q={record.qStatus}>{qStatusLabel(record.qStatus)}</dd>
      <dt>identity</dt>
      <dd data-package-record-identity={record.identity.status}>{record.identity.status}{missing}</dd>
      <dt>分析 n</dt>
      <dd data-package-record-n={record.n.analysisN === null ? 'not_recorded' : record.n.analysisN}>
        {formatNumber(record.n.analysisN)}
      </dd>
      <dt>记录里的基因</dt>
      <dd>{record.genes.map((member) => formatText(member.gene.id)).join(' / ')}</dd>
    </dl>
  );
}

export interface PackageAssemblyViewProps {
  /** Candidate groups, already built from the folded pair rows. */
  groups: PackageCandidateGroup[];
  /** `window.localStorage`, or null when the browser denies it. */
  storage: Storage | null;
}

interface AxisGuard {
  local: LocalIdentity | null;
  facts: IdentityFacts;
}

export function PackageAssemblyView({ groups, storage }: PackageAssemblyViewProps) {
  // A private-mode browser exposes `localStorage` and throws on write, so the
  // only honest availability check is an idempotent write of the current
  // assembly value. Repeating it is safe.
  const storageState = useMemo<PackageStorageState>(
    () => probePackageStorage(storage),
    [storage],
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ metaboliteId: string; refusal: PackageRefusal } | null>(null);
  const [revision, setRevision] = useState(0);

  const selections = useMemo<PackageSelection[]>(
    () => groups.map((group) => readPackageSelection(storage, group)),
    // `revision` re-reads the assembly after this view wrote it.
    [groups, storage, revision],
  );

  // The identity gate needs the axis's detail payload. One cache per hypothesis
  // id, shared by every group that names it; a failed fetch is stored as null
  // and reads `not_recorded` (blocked), never confirmed.
  const [details, setDetails] = useState<Record<string, HypothesisDetail | null>>({});
  const requested = useRef<Set<string>>(new Set());
  const [identityRevision, setIdentityRevision] = useState(0);

  const detailOf = (hypothesisId: string | null | undefined): HypothesisDetail | null => (
    typeof hypothesisId === 'string' && hypothesisId !== '' ? details[hypothesisId] ?? null : null
  );

  // One detail per axis (its first hypothesis) for the gate, plus one per
  // assembled gene for its task chips. Unassembled candidate genes are not
  // fetched: a page can list dozens of them.
  const wantedKey = useMemo(() => {
    const ids: string[] = [];
    for (const group of groups) {
      const gate = group.genes[0]?.hypotheses[0]?.hypothesis_id;
      if (typeof gate === 'string' && gate !== '') ids.push(gate);
    }
    groups.forEach((group, index) => {
      const selection = selections[index];
      if (selection === undefined) return;
      for (const geneId of selection.genes) {
        const gene = group.genes.find((candidate) => candidate.geneId === geneId);
        const id = gene?.hypotheses[0]?.hypothesis_id;
        if (typeof id === 'string' && id !== '') ids.push(id);
      }
    });
    return [...new Set(ids)].join('|');
  }, [groups, selections]);

  useEffect(() => {
    for (const id of wantedKey === '' ? [] : wantedKey.split('|')) {
      if (requested.current.has(id)) continue;
      requested.current.add(id);
      getHypothesis(id)
        .then((detail) => setDetails((current) => ({ ...current, [id]: detail })))
        .catch(() => setDetails((current) => ({ ...current, [id]: null })));
    }
  }, [wantedKey]);

  const guards = useMemo<AxisGuard[]>(
    () => groups.map((group) => {
      const gateId = group.genes[0]?.hypotheses[0]?.hypothesis_id ?? null;
      const local = readLocalIdentity(storage, group.metaboliteId);
      return { local, facts: identityFacts(detailOf(gateId), local) };
      // `identityRevision` re-reads after the guard persisted a local record.
    }),
    [groups, details, storage, identityRevision],
  );

  // The visible axis is an explicit choice first, then the first assembled
  // axis, then the first candidate. This is a display choice only: no gene is
  // ever selected automatically.
  const activeIndex = useMemo(() => {
    if (groups.length === 0) return -1;
    const explicit = groups.findIndex((group) => group.metaboliteId === activeId);
    if (explicit >= 0) return explicit;
    const assembled = selections.findIndex((selection) => selection.genes.length > 0);
    return assembled >= 0 ? assembled : 0;
  }, [groups, selections, activeId]);

  const activeGroup = activeIndex >= 0 ? groups[activeIndex] : null;
  const activeSelection = activeIndex >= 0 ? selections[activeIndex] : null;
  const axisDetail = detailOf(activeGroup?.genes[0]?.hypotheses[0]?.hypothesis_id);
  const readBinding = axisDetail ? artifactReferenceBinding(axisDetail, false) : null;
  const activeRefusal = activeGroup !== null && refusal !== null
    && refusal.metaboliteId === activeGroup.metaboliteId
    ? refusal.refusal
    : null;
  const model = activeSelection === null
    ? null
    : packageSelectionModel(activeSelection.genes, activeRefusal);
  const record = activeGroup === null
    ? null
    : readPackageRecordFor(storage, activeGroup.metaboliteId);

  // Ticket 06: the draft form reads the selected genes' details (keyed by gene
  // id). A gene whose detail was never fetched is absent, so the draft fails
  // closed with MEMBER_NOT_RECORDED instead of drafting from a guess.
  const draftDetails = useMemo<Map<string, HypothesisDetail>>(() => {
    const map = new Map<string, HypothesisDetail>();
    if (activeGroup === null || activeSelection === null) return map;
    for (const geneId of activeSelection.genes) {
      const gene = activeGroup.genes.find((candidate) => candidate.geneId === geneId);
      const id = gene?.hypotheses[0]?.hypothesis_id;
      if (typeof id !== 'string' || id === '') continue;
      const detail = details[id];
      if (detail === undefined || detail === null) continue;
      map.set(geneId, detail);
    }
    return map;
  }, [activeGroup, activeSelection, details]);

  const activate = (metaboliteId: string) => {
    setActiveId(metaboliteId);
    setRefusal(null);
  };

  const onAdd = (group: PackageCandidateGroup, gene: PackageCandidateGene) => {
    if (storageState !== 'ok') return;
    const next = addPackageGene(storage, group, gene);
    setActiveId(group.metaboliteId);
    setRefusal(next.refusal === null ? null : { metaboliteId: group.metaboliteId, refusal: next.refusal });
    setRevision((current) => current + 1);
  };

  const onRemove = (group: PackageCandidateGroup, geneId: string) => {
    if (storageState !== 'ok') return;
    removePackageGene(storage, group, geneId);
    setActiveId(group.metaboliteId);
    setRefusal(null);
    setRevision((current) => current + 1);
  };

  return (
    <div className="wb-package" data-package-view="" data-package-storage={storageState}>
      <p className="wb-package-header" data-package-header="">
        包是本地构造；registry 没有 package 对象
      </p>
      <p className="wb-package-hint">
        一个代谢物轴 = 一个包，最多 {PACKAGE_GENES_MAX} 个基因。按基因 id 升序排列，不自动选基因，也没有「全部加入」。
      </p>
      {storageState === 'unavailable' ? (
        <p className="wb-package-warn" role="alert" data-package-storage-note="storage_unavailable">
          storage_unavailable · 浏览器本地存储不可用（隐私模式或空间不足）：可以查看，不能加入或移除基因。
        </p>
      ) : null}
      {groups.length === 0 ? (
        <div className="wb-index-state" data-package-no-groups="">
          当前页没有 gene↔metabolite 配对；包只从这类配对组装。
        </div>
      ) : null}

      <div className="wb-package-groups" data-package-groups="">
        {groups.map((group, index) => {
          const selection = selections[index];
          // `undefined` only while the two lists disagree; the add then fails
          // closed (`identityBlocked` defaults to true).
          const guard: AxisGuard | undefined = guards[index];
          const isActive = index === activeIndex;
          const blocked = activeRefusal !== null && activeGroup !== null
            && activeGroup.metaboliteId === group.metaboliteId;
          return (
            <section
              className="wb-package-group"
              key={group.metaboliteId}
              data-package-group={group.metaboliteId}
              data-package-metabolite={group.metaboliteId}
              data-package-group-active={isActive ? 'true' : 'false'}
            >
              <header className="wb-package-group-head">
                <button
                  type="button"
                  className="wb-package-axis"
                  data-package-axis={group.metaboliteId}
                  aria-pressed={isActive}
                  onClick={() => activate(group.metaboliteId)}
                >
                  {isActive ? '当前轴' : '切到该轴'}
                </button>
                <span className="wb-package-metabolite-id">{group.metaboliteId}</span>
                <span className="wb-package-metabolite-label">{group.label === null ? 'label not_recorded' : group.label}</span>
                <span className="wb-package-group-summary" data-package-group-summary="">
                  {selection.genes.length === 0
                    ? '未组装'
                    : `已选 ${selection.genes.length} / ${PACKAGE_GENES_MAX}`}
                </span>
              </header>
              {/* Ticket 05: the identity gate must be confirmed before any
                  gene of this axis can be added. */}
              {guard === undefined ? null : (
                <ConditionIdentityGuards
                  group={group}
                  facts={guard.facts}
                  local={guard.local}
                  storage={storage}
                  onSaved={() => setIdentityRevision((current) => current + 1)}
                />
              )}
              <div className="wb-package-genes">
                {group.genes.filter((gene) => !gene.responseOnly).map((gene) => {
                  const selected = selection.genes.includes(gene.geneId);
                  return (
                    <GeneRow
                      key={gene.geneId}
                      group={group}
                      gene={gene}
                      selected={selected}
                      disabled={storageState !== 'ok' || selected || blocked}
                      tasks={selected ? packageGeneTasks(detailOf(gene.hypotheses[0]?.hypothesis_id)) : []}
                      identityBlocked={guard?.facts.blocked ?? true}
                      onAdd={onAdd}
                    />
                  );
                })}
              </div>
              {/* Ticket 05: `paired_response`-only genes never enter the
                  `ln`-only package; they wait on their own shelf. */}
              <PackageShelf genes={group.genes.filter((gene) => gene.responseOnly)} />
            </section>
          );
        })}
      </div>

      {model === null || activeGroup === null || activeSelection === null ? null : (
        <>
          <div className="wb-package-selected" data-package-selected-genes="">
            <span className="wb-package-axis-label">当前轴</span>
            <span className="wb-package-axis-id" data-package-active={activeGroup.metaboliteId}>
              {activeGroup.metaboliteId}
            </span>
            {model.genes.length === 0 ? (
              <span className="wb-package-empty" data-package-empty="">还没有加入基因</span>
            ) : (
              model.genes.map((geneId) => (
                <span className="wb-package-sel" key={geneId} data-package-selected={geneId}>
                  <span className="wb-package-sel-id">{geneId}</span>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-package-remove"
                    data-package-remove={geneId}
                    disabled={storageState !== 'ok'}
                    onClick={() => onRemove(activeGroup, geneId)}
                  >
                    移除
                  </button>
                </span>
              ))
            )}
          </div>

          <div className="wb-package-summary" data-package-summary="">{model.summary}</div>
          <div className="wb-package-state" data-package-state={model.state}>{PACKAGE_STATE_TEXT[model.state]}</div>

          {model.refusal === null ? null : (
            <div
              className="wb-package-refusal"
              role="alert"
              data-package-refusal={model.refusal.code}
              data-package-overcap={model.overcap === null ? undefined : model.overcap.code}
              data-package-overcap-count={model.overcap === null ? undefined : model.overcap.count}
            >
              {model.refusal.text}
            </div>
          )}
          <div className="wb-package-issues" data-package-issues="">
            {model.issues.map((code) => (
              <span className="wb-package-issue" key={code} data-package-issue={code}>{code}</span>
            ))}
          </div>

          <div
            className="wb-package-record"
            data-package-record={record === null ? 'none' : record.packageId}
            data-package-record-state={record === null ? 'not_assembled' : record.draftState}
          >
            {record === null ? (
              <span className="wb-package-record-none" data-package-record-none="">
                本地 record：not_assembled（这个代谢物轴还没有包记录）
              </span>
            ) : (
              <RecordFacts record={record} />
            )}
          </div>

          <p className="wb-package-note" data-package-note="">
            analysis n 不在列表响应里，只有详情 run 记录或本地 record 才有；这里不推算，缺就写 not_recorded。
          </p>

          {/* Ticket 06: the draft, its append-only history and the A4 print,
              mounted for the current axis after the identity gate. */}
          <PackageDraftForm
            selection={activeSelection}
            details={draftDetails}
            identity={guards[activeIndex]?.facts ?? null}
            storage={storage}
            readDataset={readBinding?.entity_id === activeGroup?.metaboliteId ? readBinding.dataset_version : null}
            onSaved={() => setRevision((current) => current + 1)}
          />
        </>
      )}
    </div>
  );
}
