import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useWorkbench } from '../store.ts';
import { executionKey, useCanvasExecutions } from '../lib/canvas-execution.ts';
import { writeClipboardText } from '../lib/browser-compat.ts';
import { evidenceAnatomy } from '../lib/evidence/anatomy.ts';
import { resolveCurrentResearchLocator, resolveResearchLocatorOrigin, type ResearchEvidenceLocator, type ResearchLocatorNavigation,
  type ResearchLocatorResult } from '../lib/research-evidence-locator.ts';

export interface ResearchLocatorControls {
  references: ReadonlyMap<string, ResearchEvidenceLocator>;
  read: (locator: ResearchEvidenceLocator) => ResearchLocatorResult;
  open: (navigation: ResearchLocatorNavigation) => ResearchLocatorResult;
  openNativeSession: () => void;
  restore?: ResearchLocatorNavigation;
}

export function researchLocatorValue(value: unknown): string {
  return value == null ? '未记录' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function locatorLabel({ target }: ResearchEvidenceLocator): string {
  switch (target.kind) {
    case 'publication': return '独立发表';
    case 'evidence-row': return '证据行 · ' + (target.row.kind === 'confounder' ? '混杂检查'
      : target.row.kind === 'relation' ? target.row.edgeId : target.row.id);
    case 'source-text': return `捕获片段 · ${target.citation.start}–${target.citation.end}`;
    case 'dataset-profile': return `概况字段 · ${target.citation.pointer}`;
  }
}

function locatorDetails(locator: ResearchEvidenceLocator, result: Extract<ResearchLocatorResult, { ok: true }>) {
  const { binding, target, attemptId } = locator;
  const fields: [string, string, string][] = [
    ['task', '任务', binding.taskId], ['request', '请求', binding.requestId], ['attempt', '尝试', attemptId],
    ['session', '原生会话', binding.sessionId], ['publication', '发表调用', binding.publicationCallId],
  ];
  if (result.kind === 'scientific') {
    const { evidence, artifact } = result;
    fields.push(['record', '科学记录', evidence.id], ['step', '步骤', artifact.identity.stepId],
      ['version', '数据版本', evidence.datasetVersion ?? '未记录'], ['condition', '条件', evidence.condition ?? '未记录'],
      ['calls', '输入调用', artifact.identity.inputCallIds.join('、')]);
    if (target.kind === 'evidence-row') fields.push(['row', '证据行', target.row.kind === 'confounder'
      ? '混杂检查' : target.row.kind === 'relation' ? `${target.row.edgeId}（关系行 ${target.row.index + 1}）` : target.row.id]);
    const { header } = evidenceAnatomy(evidence);
    return { fields, status: header.fixture ? '受控示例 · 不可作为科学引用' : `科学证据 · ${header.validationText}`,
      kind: header.fixture ? 'fixture' : 'scientific', excerpt: null, limits: [] };
  }
  if (target.kind === 'source-text' && result.cited.kind === 'source-text') {
    const { snapshot } = result.cited;
    const { capture } = snapshot;
    fields.push(['call', '来源调用', target.citation.callId], ['url', '实际来源', snapshot.resolvedUrl],
      ['input-url', '请求来源', snapshot.requestedUrl], ['fetched', '捕获时间', snapshot.fetchedAt],
      ['version', '来源版本', snapshot.sourceVersion ? `${snapshot.sourceVersion.kind} ${snapshot.sourceVersion.value}` : '未记录'],
      ['range', 'UTF-16 区间（左闭右开）', `[${target.citation.start}, ${target.citation.end})`],
      ['capture', '留存范围', `${capture.bytesRetained} 字节 · UTF-16 [0, ${snapshot.text.length})`],
      ['body', '正文捕获', capture.bodyComplete ? '完整正文捕获' : '部分正文捕获'],
      ['extraction', '抽取', `${capture.extractor} · ${capture.extractionComplete ? '完整' : '不完整'}`],
      ['hash', '留存文字 SHA-256', capture.textSha256],
      ['body-hash', '完整正文 SHA-256', capture.rawBodySha256 ?? '未记录']);
    return { fields, status: '外部来源 · 摘录已核对 · 来源陈述待验证', kind: 'external',
      excerpt: snapshot.text.slice(target.citation.start, target.citation.end), limits: capture.limitations };
  }
  if (target.kind === 'dataset-profile' && result.cited.kind === 'dataset-profile') {
    const { profile, value } = result.cited;
    fields.push(['call', '数据概况调用', target.citation.callId], ['version', '数据概况版本', profile.datasetVersion],
      ['pointer', '字段指针', target.citation.pointer], ['observed', '读取时间', profile.observedAt]);
    return { fields, status: '数据概况 · 字段已核对 · 适用性推断待验证', kind: 'profile',
      excerpt: researchLocatorValue(value), limits: profile.limitations };
  }
  return null;
}

function EvidenceLocator({ locator, placement, controls }: { locator: ResearchEvidenceLocator; placement: string; controls: ResearchLocatorControls }) {
  const restore = controls.restore?.placement === placement && controls.restore.locator.id === locator.id;
  const [open, setOpen] = useState(restore);
  const [notice, setNotice] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!restore || !button.current) return;
    let details = button.current.closest('details');
    while (details) {
      details.open = true;
      if (details.hasAttribute('data-a2ui-research-preview')) break;
      details = details.parentElement?.closest('details') ?? null;
    }
    button.current.focus();
  }, [restore]);

  const read = open ? controls.read(locator) : undefined;
  const details = read?.ok ? locatorDetails(locator, read) : null;
  const copy = () => {
    const current = controls.read(locator);
    if (!current.ok) { setNotice(current.message); return; }
    const info = locatorDetails(locator, current);
    if (!info || info.kind === 'fixture') return;
    const text = [info.status, ...info.fields.map(([, label, value]) => `${label} ${value}`),
      ...(info.excerpt === null ? [] : [info.excerpt]), ...info.limits].join('\n');
    void writeClipboardText(text).then(() => setNotice('已复制定位信息'), () => setNotice('复制失败，可选择定位信息文字。'));
  };
  return <details data-a2ui-evidence-locator={locator.id} data-research-locator-kind={locator.target.kind}
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{locatorLabel(locator)}</summary>
    {read ? <>
      {details ? <>
        <p data-research-locator-status={details.kind}>{details.status}</p>
        <dl>{details.fields.map(([key, label, value]) => <div key={key}>
          <dt>{label}</dt><dd data-research-locator-field={key}>{value}</dd>
        </div>)}</dl>
        {details.excerpt !== null ? <pre data-research-locator-excerpt="">{details.excerpt}</pre> : null}
        {details.limits.length ? <ul>{details.limits.map((limit, index) => <li key={index}>{limit}</li>)}</ul> : null}
      </> : <p role="status" data-research-locator-rejected="">{read.ok ? '无法核对引用内容。' : read.message}</p>}
      <button ref={button} className="wb-toolbar-btn" type="button" data-research-locator-open="" onClick={() => {
        const result = controls.open({ locator, placement });
        if (!result.ok) setNotice(result.message);
      }}>{read.ok ? '定位原记录' : '重新核对定位'}</button>
      {details && details.kind !== 'fixture' ? <button className="wb-toolbar-btn" type="button" data-research-locator-copy="" onClick={copy}>复制定位信息</button> : null}
      {!read.ok ? <button className="wb-toolbar-btn" type="button" onClick={controls.openNativeSession}>查看原生执行轨迹</button> : null}
      {notice ? <p role="status" data-research-locator-notice="">{notice}</p> : null}
    </> : null}
  </details>;
}

export function EvidenceLocatorLinks({ ids, group, controls }: { ids: readonly string[] | undefined; group: string[]; controls?: ResearchLocatorControls }) {
  if (!controls) return null;
  return ids?.map(id => {
    const locator = controls.references.get(id);
    return locator ? <EvidenceLocator key={id} locator={locator} placement={JSON.stringify([...group, id])} controls={controls} /> : null;
  });
}

/** The target keeps the same exact-reference guard while it is open. */
export function useLocatedResearchRecord(nodeId: string | null) {
  const focus = useWorkbench(state => state.selectedId === nodeId && state.focusRequest?.id === nodeId
    && state.projectId === state.focusRequest.researchLocator?.locator.projectId ? state.focusRequest : null);
  const navigation = focus?.researchLocator;
  const locator = navigation?.locator;
  const view = useCanvasExecutions(state => locator ? state.views[executionKey(locator.projectId, locator.requestNodeId)] : undefined);
  const nodes = useWorkbench(state => state.nodes);
  const projectId = useWorkbench(state => state.projectId);
  const selectedId = useWorkbench(state => state.selectedId);
  const resolved = useMemo(() => locator ? resolveCurrentResearchLocator(locator, view, { projectId, selectedId, nodes }, 'record') : null,
    [locator, view, projectId, selectedId, nodes]);
  return focus && navigation && resolved?.ok && resolved.nodeId === nodeId ? { navigation, resolved, nonce: focus.nonce } : null;
}

export function useResearchLocationFocus(container: RefObject<HTMLElement | null>, nonce?: number) {
  useLayoutEffect(() => {
    if (nonce === undefined) return;
    const item = container.current?.querySelector<HTMLElement>('[data-research-located]');
    if (!item) return;
    const disclosure = item.closest('details');
    if (disclosure) disclosure.open = true;
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [container, nonce]);
}

export function ReturnToEvidenceLocator({ navigation }: { navigation: ResearchLocatorNavigation }) {
  const [unavailable, setUnavailable] = useState(false);
  return <div>
    <button type="button" className="wb-toolbar-btn" data-research-locator-return="" onClick={event => {
      event.stopPropagation();
      const { locator } = navigation;
      const current = useWorkbench.getState();
      const view = useCanvasExecutions.getState().views[executionKey(locator.projectId, locator.requestNodeId)];
      const result = resolveResearchLocatorOrigin(locator, view, current);
      if (!result.ok) {
        setUnavailable(true);
        return;
      }
      current.focusNode(locator.requestNodeId, { researchLocator: navigation });
    }}>返回研究范围</button>
    {unavailable ? <p role="status">原研究范围已更改或不可用。</p> : null}
  </div>;
}
