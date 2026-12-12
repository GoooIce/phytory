import { createContext, Fragment, useContext, useMemo, useState } from 'react';
import { ForestPlot } from '../figures/ForestPlot.tsx';
import { AbsenceNote } from '../evidence/AbsenceNote.tsx';
import { writeClipboardText } from '../lib/browser-compat.ts';
import {
  researchPreviewKey,
  validateBoundResearchPreview,
  type ResearchPreviewData,
  type ResearchPreviewEntry,
  type ResearchPreviewFigure,
  type ResearchPreviewFigureRef,
  type ResearchScope,
} from '../lib/structured-research/index.ts';
import type { CanvasViewAction } from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';
import { EvidenceLocatorLinks, type ResearchLocatorControls } from './ResearchEvidenceLocator.tsx';

interface PreviewLinks {
  sources?: ReadonlyMap<string, () => void>;
  figures?: readonly ResearchPreviewFigure[];
  locators?: ResearchLocatorControls;
  actions?: readonly CanvasViewAction[];
}

interface ResearchPreviewProps extends PreviewLinks {
  owner: string;
  data: ResearchPreviewData;
  /** Select one existing catalog section for an agent-composed view. */
  preset?: (typeof sections)[number]['component'];
  locatorFallback?: { issues: string[]; openNativeSession: () => void };
}

const Links = createContext<PreviewLinks>({});
const sections = [
  { id: 'scope', component: 'ResearchScope' },
  { id: 'progress', component: 'ResearchProgress' },
  { id: 'sources', component: 'EvidenceLocator' },
  { id: 'figure', component: 'ResearchFigure' },
  { id: 'questions', component: 'ResearchQuestions' },
] as const;

function ScopeDetails({ scope }: { scope: ResearchScope }) {
  const target = [scope.target.type, scope.target.id, scope.target.label].filter(Boolean).join(' · ');
  const counts = scope.counts;
  const rows = [
    { id: 'target', label: '所读对象', value: target || null },
    { id: 'condition', label: '条件', value: scope.condition },
    { id: 'dataset-version', label: '数据版本', value: scope.datasetVersion },
    { id: 'material', label: '材料', value: scope.material },
    ...(scope.task ? [
      { id: 'task', label: '任务', value: scope.task.taskId },
      { id: 'attempt', label: '尝试', value: scope.task.attemptId },
    ] : []),
    ...(scope.confirmed === null ? [] : [{ id: 'confirmed', label: '调查范围', value: scope.confirmed ? '已确认' : '待确认' }]),
    ...(scope.revision === null ? [] : [{ id: 'revision', label: '修订自任务', value: scope.revision }]),
    { id: 'analysis', label: '分析', value: scope.analysisId },
    { id: 'filters', label: '筛选', value: scope.filters.join(' · ') || null },
    { id: 'coverage', label: '覆盖', value: scope.coverage },
    { id: 'effective-n', label: '有效样本量', value: counts.effectiveN },
    { id: 'total', label: counts.unit ? `${counts.unit}总数` : '记录总数', value: counts.total },
    { id: 'loaded', label: counts.unit ? `已加载${counts.unit}` : '已加载数', value: counts.loaded },
    ...(scope.coverage === null ? [] : [{ id: 'threshold', label: 'Bonferroni 阈值', value: scope.thresholdP }]),
  ];
  return <section data-a2ui-research-scope="" aria-label="研究范围">
    <h3>研究范围</h3>
    <dl data-a2ui-research-details="">{rows.map(({ id, label, value }) => <div key={id}>
      <dt>{label}</dt><dd data-a2ui-scope-field={id}>{value ?? '未记录'}</dd>
    </div>)}</dl>
    {scope.absences.map(({ cause, subject }) => <AbsenceNote key={`${cause}:${subject}`} cause={cause} subject={subject} />)}
  </section>;
}

function EntryNotes({ entry }: { entry: ResearchPreviewEntry }) {
  return <ul>{entry.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>;
}

function OriginalSourceButton({ sourceId }: { sourceId: string }) {
  const links = useContext(Links);
  const open = links.actions === undefined || links.actions.includes('source') ? links.sources?.get(sourceId) : undefined;
  return open ? <button className="wb-toolbar-btn" type="button" onClick={open}>查看原记录</button> : null;
}

function LocatorLinks({ ids, group }: { ids: string[] | undefined; group: string[] }) {
  const links = useContext(Links);
  return <EvidenceLocatorLinks ids={ids} group={group}
    controls={links.actions === undefined || links.actions.includes('source') ? links.locators : undefined} />;
}

export function ForestReadback({ figure, restoringId }: {
  figure: Extract<ResearchPreviewFigure, { chartType: 'forest' }>; restoringId?: string;
}) {
  const actions = useContext(Links).actions;
  const selectable = actions === undefined || actions.includes('select_pair');
  const { rows, title } = figure.plot;
  const [chosen, select] = useState<string | null>(restoringId ?? null);
  const positions = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);
  const selected = selectable && chosen && positions.has(chosen) ? chosen : null;
  const locator = selected ? figure.rowLocators.get(selected) : undefined;
  return <>
    <p>{figure.details}</p>
    <ForestPlot rows={rows} title={title} selectedId={selected} onSelect={selectable ? row => select(row.id) : undefined} />
    <div className="wb-research-readings">
      <table>
        <caption>已加载读数</caption>
        <thead><tr>{['原始行', '对象', '效应', '95% CI', '统计单位', '有效 n'].map(column =>
          <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}>
          <td>{selectable ? <button className="wb-toolbar-btn" type="button" aria-pressed={selected === row.id}
            onClick={() => select(row.id)}>{row.id}</button> : row.id}</td>
          <td>{row.candidate}</td><td>{row.effect ?? '未记录'}</td>
          <td>{row.ciLow === null && row.ciHigh === null ? '未记录' : `${row.ciLow ?? '未记录'}–${row.ciHigh ?? '未记录'}`}</td>
          <td>{row.unit}</td><td>{row.n ?? '未记录'}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {selected ? <button className="wb-toolbar-btn" type="button" onClick={() => select(null)}>清除选择</button> : null}
    {locator ? <LocatorLinks ids={[locator]} group={['figure', figure.sourceId]} /> : null}
  </>;
}

function FigureDisclosure({ reference }: { reference: ResearchPreviewFigureRef }) {
  const { figures, locators } = useContext(Links);
  const figure = figures?.find(item => item.sourceId === reference.sourceId);
  const restore = figure?.chartType === 'forest' && locators?.restore
    ? [...figure.rowLocators].find(([, id]) => id === locators.restore?.locator.id)?.[0] : undefined;
  const [open, setOpen] = useState(Boolean(restore));
  const issue = reference.issue ?? (!figure ? '图形引用与当前记录不匹配。' : null);
  return <details data-a2ui-research-figure={reference.sourceId} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{reference.label}</summary>
    {open ? <>
      {issue || !figure ? <p role="status">{issue}</p>
        : <ForestReadback figure={figure} restoringId={restore} />}
      <OriginalSourceButton sourceId={reference.sourceId} />
    </> : null}
  </details>;
}

function ResearchQuestionsSection({ data }: { data: ResearchPreviewData }) {
  const { questions, sources } = data;
  const [feedback, setFeedback] = useState('');
  const actions = useContext(Links).actions;
  if (!questions?.length) return null;
  return <section data-a2ui-research-questions="" aria-label="建议下一问">
    <h3>建议下一问</h3>
    <ol>{questions.map(question => {
      const source = sources?.find(item => item.id === question.sourceId);
      if (!source) return null;
      return <li key={question.prompt}>
        <p>{question.prompt}</p>
        <details data-a2ui-question-basis={question.sourceId}>
          <summary>推荐依据</summary>
          <p>{question.reason}</p><p>{source.label} · {question.sourceId}</p>
          <OriginalSourceButton sourceId={question.sourceId} />
          <LocatorLinks ids={question.locatorIds} group={['question', question.prompt]} />
        </details>
        {(actions === undefined || actions.includes('quote')) && <button className="wb-toolbar-btn" type="button" data-a2ui-copy-question="" onClick={() => {
          void writeClipboardText(question.prompt).then(() => setFeedback('已复制问句'), () => setFeedback('复制失败，可选择问句文字'));
        }}>复制问句</button>}
      </li>;
    })}</ol>
    {feedback ? <p role="status">{feedback}</p> : null}
  </section>;
}

function renderSection(component: (typeof sections)[number]['component'], data: ResearchPreviewData) {
  switch (component) {
    case 'ResearchScope':
      return <ScopeDetails scope={data.scope} />;
    case 'ResearchProgress':
      return data.kind && data.status ? <section data-a2ui-research-progress={data.kind} aria-label="研究进度">
        <p role="status">{data.status}</p>
        {data.steps?.length ? <ol>{data.steps.map(step => <li key={step.id}><details data-a2ui-research-step={step.id}>
          <summary>{step.label}</summary><EntryNotes entry={step} />
          <LocatorLinks ids={step.locatorIds} group={['step', step.id]} />
        </details></li>)}</ol> : null}
      </section> : null;
    case 'EvidenceLocator':
      return data.sources?.length ? <section data-a2ui-research-sources="" aria-label="原生出处">
        <h3>出处和产物</h3>
        {data.sources.map(source => <details key={source.id} data-a2ui-research-source={source.id}>
          <summary>{source.label}</summary>
          <EntryNotes entry={source} />
          <OriginalSourceButton sourceId={source.id} />
          <LocatorLinks ids={source.locatorIds} group={['source', source.id]} />
        </details>)}
      </section> : null;
    case 'ResearchFigure':
      return <>{data.figures?.map(reference => <FigureDisclosure key={reference.sourceId} reference={reference} />) ?? null}</>;
    case 'ResearchQuestions':
      return <ResearchQuestionsSection data={data} />;
  }
}

function ResearchSurface({ owner, data, links, preset }: { owner: string; data: ResearchPreviewData; links: PreviewLinks;
  preset?: ResearchPreviewProps['preset'] }) {
  const verified = useMemo(() => {
    try {
      return validateBoundResearchPreview({ owner, data }, owner, data);
    } catch {
      return null;
    }
  }, [owner, data]);

  if (!verified) return <p role="status">研究范围或记录无法核对，可使用原生详情。</p>;
  const selectedSections = preset ? sections.filter(section => section.component === preset) : sections;
  return (
    <Links.Provider value={links}>
      <div>
        {selectedSections.map(section => (
          <Fragment key={section.id}>{renderSection(section.component, verified)}</Fragment>
        ))}
      </div>
    </Links.Provider>
  );
}

/** A display-only surface owned by a single selected record. The native details remain available. */
export function ResearchPreview({ owner, data, sources, figures, locators, locatorFallback, preset, actions }: ResearchPreviewProps) {
  const [open, setOpen] = useState(Boolean(locators?.restore));
  if (preset) return <div className="wb-research-preview" data-a2ui-research-preset={preset}>
    <ResearchSurface key={JSON.stringify([researchPreviewKey(owner, data), preset])}
      owner={owner} data={data} links={{ sources, figures, locators, actions }} preset={preset} />
  </div>;
  return <details className="wb-research-preview" data-a2ui-research-preview={data.kind}
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>展开研究详情</summary>
    {open ? <><div data-a2ui-research-owner={owner}>
      {locatorFallback ? <section data-research-locator-unavailable="" aria-label="无法定位的引用">
        <ul role="status">{locatorFallback.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
        <button className="wb-toolbar-btn" type="button" onClick={locatorFallback.openNativeSession}>查看原生执行轨迹</button>
      </section> : null}
      <ResearchSurface key={researchPreviewKey(owner, data)} owner={owner} data={data} links={{ sources, figures, locators, actions }} />
    </div></> : null}
  </details>;
}
