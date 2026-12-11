/**
 * CopilotKit Generative UI catalog & surface host for ADR 0038 academic cards
 * (`urn:genieyumi:academic-card:1`).
 *
 * Mirrors `AnalysisChartSurface.tsx`: validates each structured tool payload
 * once via Zod, builds a local headless `SurfaceProcessor`, renders via
 * `<CopilotSurface>`, and fails closed to `InvalidAcademicCard` on malformed data.
 */
import { createContext, Fragment, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { z } from 'zod';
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
  validateLiteratureAudit,
  validatePaperReview,
  type LiteratureAuditValidationResult,
  type PaperReviewValidationResult,
} from '../lib/academic/contracts.ts';
import { useWorkbench } from '../store.ts';
import { getAcademicSpecialtyCopy } from '../lib/canvas-specialty-i18n.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import {
  InvalidAcademicCard,
  LiteratureAuditCard,
  type AcademicCardVariant,
} from './LiteratureAuditCard.tsx';
import { PeerReviewChecklistCard } from './PeerReviewChecklistCard.tsx';

export const ACADEMIC_CARD_CATALOG_ID = 'urn:genieyumi:academic-card:1';

export interface AcademicCardHostContextValue {
  nodeId: string;
  variant: AcademicCardVariant;
  locale: WorkbenchLocale;
  readOnly?: boolean;
  literatureValidations: readonly LiteratureAuditValidationResult[];
  paperReviewValidations: readonly PaperReviewValidationResult[];
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}

const AcademicCardHostContext = createContext<AcademicCardHostContextValue>({
  nodeId: '',
  variant: 'compact',
  locale: 'zh',
  literatureValidations: [],
  paperReviewValidations: [],
});

const academicItemSchema = z.object({
  index: z.number().int().nonnegative(),
}).strict();

function makeAcademicCardCatalog() {
  return new SurfaceCatalog<CopilotCatalogComponent>(ACADEMIC_CARD_CATALOG_ID, researchPreviewVersion, [
    createCopilotCatalogComponent(
      { name: 'AcademicCardStack', schema: z.object({ children: ChildListSchema }).strict() },
      ({ context, buildChild }) => (
        <div className="wb-ac-stack wb-lit-stack" data-academic-card-surface="">
          {(context.componentModel.properties.children as string[]).map(id => (
            <Fragment key={id}>{buildChild(id)}</Fragment>
          ))}
        </div>
      ),
    ),
    createCopilotCatalogComponent(
      { name: 'LiteratureAuditCard', schema: academicItemSchema },
      ({ context }) => {
        const index = context.componentModel.properties.index as number;
        const payload = useSurfaceValue<unknown>(context.dataModel, `/audits/${index}`);
        const host = useContext(AcademicCardHostContext);
        const validation = host.literatureValidations[index];
        return (
          <LiteratureAuditCard
            nodeId={host.nodeId}
            auditIndex={index}
            payload={payload}
            validation={validation}
            variant={host.variant}
            readOnly={host.readOnly}
            onOpenDrawer={host.onOpenDrawer}
            onOpenFullscreen={host.onOpenFullscreen}
          />
        );
      },
    ),
    createCopilotCatalogComponent(
      { name: 'InvalidAcademicCard', schema: academicItemSchema },
      ({ context }) => {
        const index = context.componentModel.properties.index as number;
        const payload = useSurfaceValue<unknown>(context.dataModel, `/audits/${index}`);
        const host = useContext(AcademicCardHostContext);
        const validation = host.literatureValidations[index] ?? validateLiteratureAudit(payload);
        if (validation.ok) return null;
        return (
          <InvalidAcademicCard
            title={getAcademicSpecialtyCopy(host.locale).invalid.literatureTitle(validation.rawTopic)}
            errors={validation.errors}
            rawPayload={payload}
            compact={host.variant === 'compact'}
          />
        );
      },
    ),
    createCopilotCatalogComponent(
      { name: 'PeerReviewChecklistCard', schema: academicItemSchema },
      ({ context }) => {
        const index = context.componentModel.properties.index as number;
        const payload = useSurfaceValue<unknown>(context.dataModel, `/reviews/${index}`);
        const host = useContext(AcademicCardHostContext);
        const validation = host.paperReviewValidations[index];
        return (
          <PeerReviewChecklistCard
            nodeId={host.nodeId}
            reviewIndex={index}
            payload={payload}
            validation={validation}
            variant={host.variant}
            readOnly={host.readOnly}
            onOpenDrawer={host.onOpenDrawer}
            onOpenFullscreen={host.onOpenFullscreen}
          />
        );
      },
    ),
    createCopilotCatalogComponent(
      { name: 'InvalidPeerReviewCard', schema: academicItemSchema },
      ({ context }) => {
        const index = context.componentModel.properties.index as number;
        const payload = useSurfaceValue<unknown>(context.dataModel, `/reviews/${index}`);
        const host = useContext(AcademicCardHostContext);
        const validation = host.paperReviewValidations[index] ?? validatePaperReview(payload);
        if (validation.ok) return null;
        return (
          <InvalidAcademicCard
            title={getAcademicSpecialtyCopy(host.locale).invalid.reviewTitle(validation.rawDraftPath)}
            errors={validation.errors}
            rawPayload={payload}
            compact={host.variant === 'compact'}
          />
        );
      },
    ),
  ]);
}

function useAcademicListSurface(input: {
  items: readonly unknown[];
  componentKinds: readonly string[];
  surfaceId: string;
  itemPrefix: string;
  dataPath: '/audits' | '/reviews';
}): { surface: SurfaceModel<CopilotCatalogComponent> | null; surfaceError: string | null } {
  const { items, componentKinds, surfaceId, itemPrefix, dataPath } = input;
  const layoutKey = `${surfaceId}:${componentKinds.join(',')}`;
  const [surface, setSurface] = useState<SurfaceModel<CopilotCatalogComponent> | null>(null);
  const [surfaceError, setSurfaceError] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (items.length === 0) {
      setSurface(null);
      return;
    }
    const catalog = makeAcademicCardCatalog();
    const processor = new SurfaceProcessor([catalog]);
    try {
      const childIds = items.map((_, index) => `${itemPrefix}-${index}`);
      processor.processMessages([
        {
          version: researchPreviewVersion,
          createSurface: {
            surfaceId,
            catalogId: ACADEMIC_CARD_CATALOG_ID,
            components: [
              { id: 'root', component: 'AcademicCardStack', children: childIds },
              ...items.map((_, index) => ({
                id: `${itemPrefix}-${index}`,
                component: componentKinds[index],
                index,
              })),
            ],
          },
        },
        {
          version: researchPreviewVersion,
          updateDataModel: {
            surfaceId,
            path: dataPath,
            value: [...items],
          },
        },
      ]);
      setSurface(processor.getSurface(surfaceId) ?? null);
      setSurfaceError(null);
    } catch (error) {
      setSurface(null);
      setSurfaceError(error instanceof Error ? error.message : String(error));
    }
    return () => processor.dispose();
  }, [layoutKey, items, componentKinds, surfaceId, itemPrefix, dataPath]);

  return { surface, surfaceError };
}

export function LiteratureAuditList({
  nodeId,
  audits,
  variant = 'compact',
  readOnly,
  onOpenDrawer,
  onOpenFullscreen,
}: {
  nodeId: string;
  audits: readonly unknown[];
  variant?: AcademicCardVariant;
  readOnly?: boolean;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}) {
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).invalid;
  const validations = useMemo(
    () => audits.map(audit => validateLiteratureAudit(audit)),
    [audits],
  );
  const componentKinds = useMemo(
    () => validations.map(res => (res.ok ? 'LiteratureAuditCard' : 'InvalidAcademicCard')),
    [validations],
  );
  const { surface, surfaceError } = useAcademicListSurface({
    items: audits,
    componentKinds,
    surfaceId: `academic-card:${nodeId}:${variant}`,
    itemPrefix: 'audit',
    dataPath: '/audits',
  });

  const hostValue = useMemo<AcademicCardHostContextValue>(
    () => ({
      nodeId,
      variant,
      locale,
      readOnly,
      literatureValidations: validations,
      paperReviewValidations: [],
      onOpenDrawer,
      onOpenFullscreen,
    }),
    [nodeId, variant, locale, readOnly, validations, onOpenDrawer, onOpenFullscreen],
  );

  if (audits.length === 0) return null;
  if (surfaceError) {
    return (
      <InvalidAcademicCard
        title={copy.literatureSurfaceError}
        errors={[surfaceError]}
        compact={variant === 'compact'}
      />
    );
  }
  if (!surface) return null;

  return (
    <AcademicCardHostContext.Provider value={hostValue}>
      <CopilotSurface surface={surface} />
    </AcademicCardHostContext.Provider>
  );
}

export function PeerReviewChecklistList({
  nodeId,
  reviews,
  variant = 'compact',
  readOnly,
  onOpenDrawer,
  onOpenFullscreen,
}: {
  nodeId: string;
  reviews: readonly unknown[];
  variant?: AcademicCardVariant;
  readOnly?: boolean;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}) {
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).invalid;
  const validations = useMemo(
    () => reviews.map(review => validatePaperReview(review)),
    [reviews],
  );
  const componentKinds = useMemo(
    () => validations.map(res => (res.ok ? 'PeerReviewChecklistCard' : 'InvalidPeerReviewCard')),
    [validations],
  );
  const { surface, surfaceError } = useAcademicListSurface({
    items: reviews,
    componentKinds,
    surfaceId: `academic-review-card:${nodeId}:${variant}`,
    itemPrefix: 'review',
    dataPath: '/reviews',
  });

  const hostValue = useMemo<AcademicCardHostContextValue>(
    () => ({
      nodeId,
      variant,
      locale,
      readOnly,
      literatureValidations: [],
      paperReviewValidations: validations,
      onOpenDrawer,
      onOpenFullscreen,
    }),
    [nodeId, variant, locale, readOnly, validations, onOpenDrawer, onOpenFullscreen],
  );

  if (reviews.length === 0) return null;
  if (surfaceError) {
    return (
      <InvalidAcademicCard
        title={copy.reviewSurfaceError}
        errors={[surfaceError]}
        compact={variant === 'compact'}
      />
    );
  }
  if (!surface) return null;

  return (
    <AcademicCardHostContext.Provider value={hostValue}>
      <CopilotSurface surface={surface} />
    </AcademicCardHostContext.Provider>
  );
}
