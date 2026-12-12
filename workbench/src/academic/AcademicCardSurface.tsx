/**
 * Validated typed React surface host for ADR 0038 / ADR-0032 academic cards.
 *
 * Validates each structured tool payload once via Zod and fails closed to
 * `InvalidAcademicCard` on malformed data without message-bus loopback.
 */
import { useMemo } from 'react';
import {
  validateLiteratureAudit,
  validatePaperReview,
} from '../lib/academic/contracts.ts';
import { useWorkbench } from '../store.ts';
import { getAcademicSpecialtyCopy } from '../lib/canvas-specialty-i18n.ts';
import {
  InvalidAcademicCard,
  LiteratureAuditCard,
  type AcademicCardVariant,
} from './LiteratureAuditCard.tsx';
import { PeerReviewChecklistCard } from './PeerReviewChecklistCard.tsx';

export const ACADEMIC_CARD_CATALOG_ID = 'urn:genieyumi:academic-card:1';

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
  const locale = useWorkbench((state) => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).invalid;
  const validations = useMemo(
    () => audits.map((audit) => validateLiteratureAudit(audit)),
    [audits],
  );

  if (audits.length === 0) return null;

  return (
    <div className="wb-ac-stack wb-lit-stack" data-academic-card-surface="">
      {audits.map((payload, index) => {
        const validation = validations[index];
        if (validation.ok) {
          return (
            <LiteratureAuditCard
              key={`audit-${index}`}
              nodeId={nodeId}
              auditIndex={index}
              payload={payload}
              validation={validation}
              variant={variant}
              readOnly={readOnly}
              onOpenDrawer={onOpenDrawer}
              onOpenFullscreen={onOpenFullscreen}
            />
          );
        }
        return (
          <InvalidAcademicCard
            key={`audit-${index}`}
            title={copy.literatureTitle(validation.rawTopic)}
            errors={validation.errors}
            rawPayload={payload}
            compact={variant === 'compact'}
          />
        );
      })}
    </div>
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
  const locale = useWorkbench((state) => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).invalid;
  const validations = useMemo(
    () => reviews.map((review) => validatePaperReview(review)),
    [reviews],
  );

  if (reviews.length === 0) return null;

  return (
    <div className="wb-ac-stack wb-lit-stack" data-academic-card-surface="">
      {reviews.map((payload, index) => {
        const validation = validations[index];
        if (validation.ok) {
          return (
            <PeerReviewChecklistCard
              key={`review-${index}`}
              nodeId={nodeId}
              reviewIndex={index}
              payload={payload}
              validation={validation}
              variant={variant}
              readOnly={readOnly}
              onOpenDrawer={onOpenDrawer}
              onOpenFullscreen={onOpenFullscreen}
            />
          );
        }
        return (
          <InvalidAcademicCard
            key={`review-${index}`}
            title={copy.reviewTitle(validation.rawDraftPath)}
            errors={validation.errors}
            rawPayload={payload}
            compact={variant === 'compact'}
          />
        );
      })}
    </div>
  );
}
