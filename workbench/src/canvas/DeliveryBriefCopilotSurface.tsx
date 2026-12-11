/**
 * Headless CopilotKit `<CopilotSurface>` renderer for `delivery-brief/1` Show-Me
 * Delivery Briefs (Spec #33, Ticket #42, ADR-0004).
 *
 * Strictly reuses `WorkbenchCopilotProvider` & `<CopilotSurface>` with ZERO external
 * CopilotKit Runtime (`runtimeUrl`). Every payload is validated via Zod before render;
 * any malformed payload fails closed and displays readable raw Markdown.
 *
 * Supports 3 display states:
 *   - `compact`: inline summary inside Spec execution bar / Slice card
 *   - `drawer`:  full structured reading inside `CanvasRightDrawer`
 *   - `canvas`:  expanded card when pinned onto the mind-map canvas
 */
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import { z } from 'zod';
import {
  renderExternalPrBodyMarkdown,
  type DeliveryEvidencePointer,
  type PersistedDeliveryBriefRecord,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import {
  CopilotSurface,
  createCopilotCatalogComponent,
  useSurfaceValue,
  type CopilotCatalogComponent,
} from '../lib/copilotkit-bridge.tsx';
import {
  ChildListSchema,
  SurfaceCatalog,
  SurfaceProcessor,
  researchPreviewVersion,
  type SurfaceModel,
} from '../lib/structured-research/index.ts';
import {
  DELIVERY_BRIEF_CATALOG_ID,
  buildDeliveryBriefFallbackMarkdown,
  validateDeliveryBriefZod,
  type DeliveryBriefZodResult,
  type ValidatedDeliveryBrief,
} from '../lib/phytory-delivery-brief-schema.ts';
import { writeClipboardText } from '../lib/browser-compat.ts';
import { openPhytoryWorkspaceFile } from '../lib/phytory-work-client.ts';
import {
  selectBriefBySlug,
  selectBriefError,
  usePhytoryReviewDeliveryStore,
} from '../lib/phytory-review-delivery.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { getExecutionAndDeliveryCopy } from '../lib/canvas-specialty-i18n.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { useWorkbench } from '../store.ts';
import { SafeMarkdownView } from './materials/SafeMarkdownView.tsx';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import type { WorkbenchCardProps } from './types.ts';

export type DeliveryBriefVariant = 'compact' | 'drawer' | 'canvas';

interface DeliveryBriefHostContextValue {
  locale: WorkbenchLocale;
  variant: DeliveryBriefVariant;
  slug: string;
  relativePath: string;
  signedOff: boolean;
  signoffAction?: string | null;
  rawMarkdown: string;
  validation: DeliveryBriefZodResult;
  onOpenDrawer?: () => void;
  onPinToCanvas?: () => void;
  onCopyPr?: (prMarkdown: string) => void;
  onJumpPointer?: (pointer: DeliveryEvidencePointer) => void;
}

const DeliveryBriefHostContext = createContext<DeliveryBriefHostContextValue>({
  locale: 'zh',
  variant: 'compact',
  slug: '',
  relativePath: '',
  signedOff: false,
  rawMarkdown: '',
  validation: { ok: false, errors: [getExecutionAndDeliveryCopy('zh').brief.uninitializedError] },
});

const unitSchema = z.object({}).strict();

function makeDeliveryBriefCatalog() {
  return new SurfaceCatalog<CopilotCatalogComponent>(DELIVERY_BRIEF_CATALOG_ID, researchPreviewVersion, [
    createCopilotCatalogComponent(
      { name: 'DeliveryBriefRoot', schema: z.object({ children: ChildListSchema }).strict() },
      ({ context, buildChild }) => {
        const host = useContext(DeliveryBriefHostContext);
        return (
          <section
            className={`wb-brief-surface wb-brief-surface--${host.variant}`}
            data-delivery-brief-surface=""
            data-delivery-brief-variant={host.variant}
            data-delivery-brief-slug={host.slug}
            data-delivery-brief-valid={host.validation.ok ? 'true' : 'false'}
          >
            {(context.componentModel.properties.children as string[]).map((id) => (
              <Fragment key={id}>{buildChild(id)}</Fragment>
            ))}
          </section>
        );
      },
    ),

    createCopilotCatalogComponent(
      { name: 'DeliveryBriefHeader', schema: unitSchema },
      ({ context }) => {
        const brief = useSurfaceValue<ValidatedDeliveryBrief>(context.dataModel, '/brief');
        const host = useContext(DeliveryBriefHostContext);
        if (!brief) return null;
        const copy = getExecutionAndDeliveryCopy(host.locale).brief;
        const doorClass = brief.merge_danger.door_type === 'one-way'
          ? 'wb-brief-door--one-way'
          : 'wb-brief-door--two-way';
        const doorText = brief.merge_danger.door_type === 'one-way'
          ? copy.doorOneWay
          : copy.doorTwoWay;

        return (
          <header className="wb-brief-head">
            <div className="wb-brief-head-top">
              <strong className="wb-brief-title">{brief.title}</strong>
              <span className={`wb-brief-door ${doorClass}`} data-brief-door-type={brief.merge_danger.door_type}>
                {doorText}
              </span>
              {host.signedOff ? (
                <span className="wb-brief-badge wb-brief-badge--signed" data-brief-signed-off="true">
                  {copy.signedOff}
                </span>
              ) : (
                <span className="wb-brief-badge wb-brief-badge--pending" data-brief-signed-off="false">
                  {copy.pendingSignoff}
                </span>
              )}
            </div>
            <div className="wb-brief-head-meta">
              <span>{brief.target_kind === 'spec' ? copy.targetKindSpec : copy.targetKindSlice} {brief.target_id}</span>
              <span>{copy.brake1Meta(brief.brake_status.brake1)}</span>
              <span>{copy.brake2Meta(brief.brake_status.brake2, brief.brake_status.brake2_rounds)}</span>
              {brief.git_delivery.integration_branch ? (
                <span>{copy.branchMeta}<code>{brief.git_delivery.integration_branch}</code></span>
              ) : null}
            </div>
            <div className="wb-brief-actions nodrag nopan">
              <button
                type="button"
                className="wb-work-mini-btn"
                data-delivery-copy-pr={host.slug}
                onClick={(event) => {
                  event.stopPropagation();
                  host.onCopyPr?.(renderExternalPrBodyMarkdown(brief));
                }}
              >
                {copy.copyPrBtn}
              </button>
              {host.variant !== 'drawer' && host.onOpenDrawer ? (
                <button
                  type="button"
                  className="wb-work-mini-btn"
                  data-delivery-open-drawer={host.slug}
                  onClick={(event) => {
                    event.stopPropagation();
                    host.onOpenDrawer?.();
                  }}
                >
                  {copy.openDrawerBtn}
                </button>
              ) : null}
              {host.variant !== 'canvas' && host.onPinToCanvas ? (
                <button
                  type="button"
                  className="wb-work-mini-btn"
                  data-delivery-pin-canvas={host.slug}
                  onClick={(event) => {
                    event.stopPropagation();
                    host.onPinToCanvas?.();
                  }}
                >
                  {copy.pinCanvasBtn}
                </button>
              ) : null}
            </div>
          </header>
        );
      },
    ),

    createCopilotCatalogComponent(
      { name: 'DeliverySummaryBlock', schema: unitSchema },
      ({ context }) => {
        const brief = useSurfaceValue<ValidatedDeliveryBrief>(context.dataModel, '/brief');
        const host = useContext(DeliveryBriefHostContext);
        if (!brief) return null;
        const { viewKindLabels } = getExecutionAndDeliveryCopy(host.locale);
        const viewLabel = viewKindLabels[brief.summary.view_kind] ?? brief.summary.view_kind;

        return (
          <div className="wb-brief-section" data-brief-section="summary">
            <div className="wb-brief-section-head">
              <h4>① Summary</h4>
              <span className="wb-brief-chip" data-brief-view-kind={brief.summary.view_kind}>
                {viewLabel}
              </span>
            </div>
            <p className="wb-brief-headline">{brief.summary.headline}</p>
            {host.variant !== 'compact' ? (
              <>
                <pre className="wb-brief-code" data-brief-summary-content="">{brief.summary.content}</pre>
                {brief.summary.key_points.length > 0 ? (
                  <ul className="wb-brief-list">
                    {brief.summary.key_points.map((pt, idx) => (
                      <li key={idx}>{pt}</li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : null}
          </div>
        );
      },
    ),

    createCopilotCatalogComponent(
      { name: 'DeliveryEvidenceBlock', schema: unitSchema },
      ({ context }) => {
        const brief = useSurfaceValue<ValidatedDeliveryBrief>(context.dataModel, '/brief');
        const host = useContext(DeliveryBriefHostContext);
        if (!brief) return null;
        const { brief: copy, pointerKindLabels } = getExecutionAndDeliveryCopy(host.locale);
        const colon = host.locale === 'en' ? ': ' : '：';
        const { grade_s, grade_a, research_comparison, pointers } = brief.evidence;

        return (
          <div className="wb-brief-section" data-brief-section="evidence">
            <div className="wb-brief-section-head">
              <h4>② Evidence</h4>
              <div className="wb-brief-chip-row">
                <span className="wb-brief-chip wb-brief-chip--grade-s" data-brief-grade-s-count={String(grade_s.length)}>
                  {copy.gradeSChip(grade_s.length)}
                </span>
                <span className="wb-brief-chip wb-brief-chip--grade-a" data-brief-grade-a-count={String(grade_a.length)}>
                  {copy.gradeAChip(grade_a.length)}
                </span>
              </div>
            </div>

            {host.variant !== 'compact' ? (
              <div className="wb-brief-evidence-groups">
                {grade_s.length > 0 ? (
                  <div className="wb-brief-subblock">
                    <div className="wb-brief-subtitle">{copy.gradeSHeading}</div>
                    <ul className="wb-brief-list">
                      {grade_s.map((ev) => (
                        <li key={ev.id}>
                          <strong>{ev.label}</strong>{colon}{ev.detail}
                          {ev.workspace_path ? <code> ({ev.workspace_path})</code> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="wb-brief-muted">{copy.gradeSMissing}</div>
                )}

                {grade_a.length > 0 ? (
                  <div className="wb-brief-subblock">
                    <div className="wb-brief-subtitle">{copy.gradeAHeading}</div>
                    <ul className="wb-brief-list">
                      {grade_a.map((ev) => (
                        <li key={ev.id}>
                          <strong>{ev.label}</strong>{colon}{ev.detail}
                          {ev.command ? <code> · {ev.command}</code> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {research_comparison && (research_comparison.metric_changes.length > 0 || research_comparison.chart_before_after.length > 0) ? (
                  <div className="wb-brief-subblock" data-brief-research-comparison="">
                    <div className="wb-brief-subtitle">{copy.researchComparisonHeading}</div>
                    {research_comparison.metric_changes.length > 0 ? (
                      <table className="wb-brief-metric-table">
                        <thead>
                          <tr>
                            <th>{copy.colMetric}</th>
                            <th>{copy.colBefore}</th>
                            <th>{copy.colAfter}</th>
                            <th>{copy.colDelta}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {research_comparison.metric_changes.map((m, idx) => (
                            <tr key={idx}>
                              <td>{m.metric}</td>
                              <td>{m.before}</td>
                              <td>{m.after}</td>
                              <td><strong>{m.delta}</strong></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : null}
                    {research_comparison.chart_before_after.length > 0 ? (
                      <ul className="wb-brief-list">
                        {research_comparison.chart_before_after.map((c, idx) => (
                          <li key={idx}>
                            <strong>{c.label}</strong>{colon}<code>{c.before_ref}</code> → <code>{c.after_ref}</code>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {pointers.length > 0 ? (
              <div className="wb-brief-pointers nodrag nopan" data-brief-pointers="">
                {pointers.map((ptr) => (
                  <button
                    key={`${ptr.kind}:${ptr.id}`}
                    type="button"
                    className={`wb-brief-pointer-btn wb-brief-pointer-btn--${ptr.kind}`}
                    data-brief-pointer-kind={ptr.kind}
                    data-brief-pointer-id={ptr.id}
                    title={copy.pointerJumpTooltip(ptr.ref)}
                    onClick={(event) => {
                      event.stopPropagation();
                      host.onJumpPointer?.(ptr);
                    }}
                  >
                    <span>{pointerKindLabels[ptr.kind] ?? ptr.kind}</span>
                    <strong>{ptr.label}</strong>
                    {ptr.frozen ? <span className="wb-brief-frozen-tag">{copy.frozenTag}</span> : <span className="wb-brief-frozen-tag">{copy.readOnlyTag}</span>}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      },
    ),

    createCopilotCatalogComponent(
      { name: 'DeliveryMergeDangerBlock', schema: unitSchema },
      ({ context }) => {
        const brief = useSurfaceValue<ValidatedDeliveryBrief>(context.dataModel, '/brief');
        const host = useContext(DeliveryBriefHostContext);
        if (!brief) return null;
        const copy = getExecutionAndDeliveryCopy(host.locale).brief;
        const { door_type, rationale, rollback_plan, blast_radius } = brief.merge_danger;

        return (
          <div className="wb-brief-section" data-brief-section="merge-danger">
            <div className="wb-brief-section-head">
              <h4>③ Merge Danger</h4>
              <span className={`wb-brief-door ${door_type === 'one-way' ? 'wb-brief-door--one-way' : 'wb-brief-door--two-way'}`}>
                {door_type === 'one-way' ? copy.doorOneWay : copy.doorTwoWay}
              </span>
            </div>
            <p className="wb-brief-blast-summary" data-brief-blast-summary="">
              <strong>{copy.blastRadiusPrefix}</strong>{blast_radius.summary}
            </p>
            {host.variant !== 'compact' ? (
              <div className="wb-brief-danger-details">
                <div><strong>{copy.rationalePrefix}</strong>{rationale}</div>
                <div><strong>{copy.rollbackPrefix}</strong>{rollback_plan}</div>
                {blast_radius.engineering_consumers.length > 0 ? (
                  <div data-brief-blast-engineering="">
                    <strong>{copy.engConsumersPrefix}</strong>
                    {blast_radius.engineering_consumers.join(copy.listSep)}
                  </div>
                ) : null}
                {blast_radius.downstream_claims.length > 0 ? (
                  <div data-brief-blast-claims="">
                    <strong>{copy.claimsPrefix}</strong>
                    {blast_radius.downstream_claims.join(copy.listSep)}
                  </div>
                ) : null}
                {blast_radius.downstream_charts.length > 0 ? (
                  <div data-brief-blast-charts="">
                    <strong>{copy.chartsPrefix}</strong>
                    {blast_radius.downstream_charts.join(copy.listSep)}
                  </div>
                ) : null}
                {blast_radius.analysis_scripts.length > 0 ? (
                  <div data-brief-blast-scripts="">
                    <strong>{copy.scriptsPrefix}</strong>
                    {blast_radius.analysis_scripts.join(copy.listSep)}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      },
    ),

    createCopilotCatalogComponent(
      { name: 'InvalidDeliveryBriefFallback', schema: unitSchema },
      () => {
        const host = useContext(DeliveryBriefHostContext);
        const copy = getExecutionAndDeliveryCopy(host.locale).brief;
        const errors = host.validation.ok ? [] : host.validation.errors;
        const fallbackMd = buildDeliveryBriefFallbackMarkdown(null, host.rawMarkdown, host.locale);

        return (
          <div
            className="wb-brief-fallback"
            data-delivery-brief-fallback="raw-markdown"
            role="alert"
          >
            <div className="wb-brief-fallback-banner">
              <strong>{copy.fallbackBanner}</strong>
              {errors.length > 0 ? (
                <ul className="wb-brief-fallback-errors" data-delivery-brief-errors="">
                  {errors.slice(0, 4).map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div className="wb-brief-fallback-md" data-delivery-brief-raw-markdown="">
              <SafeMarkdownView text={fallbackMd} />
            </div>
          </div>
        );
      },
    ),
  ]);
}

export function DeliveryBriefCopilotSurface({
  brief,
  rawPayload,
  rawMarkdown,
  slug,
  relativePath,
  signedOff = false,
  signoffAction = null,
  variant = 'compact',
  onOpenDrawer,
  onPinToCanvas,
}: {
  brief?: PersistedDeliveryBriefRecord | null;
  rawPayload?: unknown;
  rawMarkdown?: string;
  slug?: string;
  relativePath?: string;
  signedOff?: boolean;
  signoffAction?: string | null;
  variant?: DeliveryBriefVariant;
  onOpenDrawer?: () => void;
  onPinToCanvas?: () => void;
}) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getExecutionAndDeliveryCopy(locale).brief;
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const focusNode = useWorkbench((state) => state.focusNode);
  const select = useWorkbench((state) => state.select);
  const nodes = useWorkbench((state) => state.nodes);
  const notify = useWorkbench((state) => state.notify);

  const effectiveSlug = slug ?? brief?.slug ?? 'delivery-brief';
  const effectivePath = relativePath ?? brief?.relativePath ?? `.phytory/artifacts/deliveries/${effectiveSlug}.md`;
  const effectivePayload = rawPayload !== undefined ? rawPayload : (brief?.payload ?? brief?.rawPayload);
  const effectiveMarkdown = rawMarkdown ?? brief?.rawMarkdown ?? '';
  const effectiveSignedOff = signedOff || Boolean(brief?.signedOff);
  const effectiveSignoffAction = signoffAction ?? brief?.signoffAction ?? null;

  const validation = useMemo<DeliveryBriefZodResult>(() => {
    if (brief?.parseError && !brief.payload) {
      return { ok: false, errors: [brief.parseError] };
    }
    return validateDeliveryBriefZod(effectivePayload);
  }, [brief?.parseError, brief?.payload, effectivePayload]);

  const [surface, setSurface] = useState<SurfaceModel<CopilotCatalogComponent> | null>(null);

  useLayoutEffect(() => {
    const catalog = makeDeliveryBriefCatalog();
    const processor = new SurfaceProcessor([catalog]);
    const surfaceId = `delivery-brief:${effectiveSlug}:${variant}`;
    try {
      const components = validation.ok
        ? [
            { id: 'root', component: 'DeliveryBriefRoot', children: ['header', 'summary', 'evidence', 'danger'] },
            { id: 'header', component: 'DeliveryBriefHeader' },
            { id: 'summary', component: 'DeliverySummaryBlock' },
            { id: 'evidence', component: 'DeliveryEvidenceBlock' },
            { id: 'danger', component: 'DeliveryMergeDangerBlock' },
          ]
        : [
            { id: 'root', component: 'DeliveryBriefRoot', children: ['fallback'] },
            { id: 'fallback', component: 'InvalidDeliveryBriefFallback' },
          ];

      processor.processMessages([
        {
          version: researchPreviewVersion,
          createSurface: {
            surfaceId,
            catalogId: DELIVERY_BRIEF_CATALOG_ID,
            components,
          },
        },
        ...(validation.ok
          ? [{
              version: researchPreviewVersion,
              updateDataModel: {
                surfaceId,
                path: '/brief',
                value: validation.data,
              },
            }]
          : []),
      ]);
      setSurface(processor.getSurface(surfaceId) ?? null);
    } catch {
      setSurface(null);
    }
    return () => processor.dispose();
  }, [effectiveSlug, variant, validation]);

  const handleCopyPr = (prText: string) => {
    void writeClipboardText(prText)
      .then(() => notify('success', copy.notifyCopiedPr))
      .catch(() => notify('info', copy.notifyCopyPrFallback));
  };

  const handleJumpPointer = (pointer: DeliveryEvidencePointer) => {
    if (pointer.kind === 'evidence_record') {
      const recordNode = nodes.find((n) => n.data.record?.id === pointer.id);
      if (recordNode) {
        select(recordNode.id);
        focusNode(recordNode.id, { savedEvidence: true });
        notify('info', copy.notifyLocatedEvidence(pointer.id));
      } else {
        notify('info', copy.notifyEvidencePointer(pointer.id));
      }
      return;
    }
    if (pointer.kind === 'analysis_chart') {
      const chartNode = nodes.find((n) =>
        Array.isArray(n.data.analysisCharts)
        && n.data.analysisCharts.some((c) => {
          const rec = c as Record<string, unknown>;
          return rec.id === pointer.id || rec.title === pointer.label;
        }),
      );
      if (chartNode) {
        select(chartNode.id);
        focusNode(chartNode.id);
        notify('info', copy.notifyLocatedChart(pointer.label));
      } else {
        notify('info', copy.notifyChartPointer(pointer.ref, pointer.label));
      }
      return;
    }
    if (pointer.kind === 'workspace_file' && phytoryWorkspaceId) {
      void openPhytoryWorkspaceFile(phytoryWorkspaceId, pointer.ref)
        .then((res) => {
          notify('info', res.opened ? copy.notifyOpenedFile(res.relativePath) : copy.notifyFileLocation(res.relativePath));
        })
        .catch(() => notify('info', copy.notifyFilePointer(pointer.ref)));
      return;
    }
    notify('info', copy.notifyGenericPointer(pointer.ref));
  };

  const hostValue = useMemo<DeliveryBriefHostContextValue>(
    () => ({
      locale,
      variant,
      slug: effectiveSlug,
      relativePath: effectivePath,
      signedOff: effectiveSignedOff,
      signoffAction: effectiveSignoffAction,
      rawMarkdown: effectiveMarkdown,
      validation,
      onOpenDrawer,
      onPinToCanvas,
      onCopyPr: handleCopyPr,
      onJumpPointer: handleJumpPointer,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, variant, effectiveSlug, effectivePath, effectiveSignedOff, effectiveSignoffAction, effectiveMarkdown, validation, onOpenDrawer, onPinToCanvas],
  );

  if (!surface) {
    return (
      <div className="wb-brief-fallback" data-delivery-brief-fallback="raw-markdown">
        <SafeMarkdownView text={buildDeliveryBriefFallbackMarkdown(effectivePayload, effectiveMarkdown, locale)} />
      </div>
    );
  }

  return (
    <DeliveryBriefHostContext.Provider value={hostValue}>
      <CopilotSurface surface={surface} />
    </DeliveryBriefHostContext.Provider>
  );
}

/**
 * Canvas-pinned expanded state for a `.phytory/artifacts/deliveries/<slug>.md` node.
 */
export function PinnedDeliveryBriefNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const locale = useWorkbench((state) => state.locale);
  const copy = getExecutionAndDeliveryCopy(locale).brief;
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const select = useWorkbench((state) => state.select);
  const loadBriefBySlug = usePhytoryReviewDeliveryStore((state) => state.loadBriefBySlug);

  const relPath = data.phytoryPinnedArtifactPath ?? data.phytoryPinnedArtifact?.relativePath ?? '';
  const slug = useMemo(() => {
    const file = relPath.split('/').pop() ?? '';
    return file.replace(/\.md$/i, '') || 'delivery';
  }, [relPath]);

  const brief = usePhytoryReviewDeliveryStore((state) => selectBriefBySlug(state, slug));
  const briefError = usePhytoryReviewDeliveryStore((state) => selectBriefError(state, slug));

  useEffect(() => {
    if (!phytoryWorkspaceId || !slug || brief || briefError) return;
    void loadBriefBySlug(phytoryWorkspaceId, slug);
  }, [phytoryWorkspaceId, slug, brief, briefError, loadBriefBySlug]);

  const title = brief?.payload?.title ?? data.phytoryPinnedArtifact?.title ?? data.question ?? slug;

  return (
    <article
      className={`wb-node wb-node--delivery-brief wb-node--${tier}${selected ? ' is-selected' : ''}`}
      data-workbench-node-id={id}
      data-node-kind="delivery-brief-pin"
      data-delivery-brief-canvas-node={slug}
      data-node-tier={tier}
      tabIndex={0}
      onClick={() => select(id)}
    >
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
      {tier === 'overview' ? (
        <OverviewCardShell
          icon="file"
          tone="workflow"
          title={title}
          summary={brief?.payload?.summary.headline ?? relPath}
          status={brief?.signedOff ? 'done' : 'waiting'}
          statusLabel={brief?.signedOff ? copy.overviewSignedOff : copy.overviewPending}
        />
      ) : (
        <div className="wb-delivery-canvas-card">
          <div className="wb-delivery-canvas-drag drag-handle">
            <span>{copy.canvasDragLabel}</span>
            <code>{relPath}</code>
          </div>
          <DeliveryBriefCopilotSurface
            brief={brief}
            slug={slug}
            relativePath={relPath}
            variant="canvas"
          />
        </div>
      )}
      <Handle type="source" position={Position.Right} id="out" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
    </article>
  );
}
