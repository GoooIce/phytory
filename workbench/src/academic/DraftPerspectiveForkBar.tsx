/**
 * ADR 0038 (US-34) — Compact perspective-fork action bar for completed
 * `/paper-draft` output nodes (408px canvas card & 380px right drawer).
 *
 * Clicking any of the 4 review dimensions spawns a right-hand child draft
 * node with `forceFork: true` and `dshPreset: 'standard'` prefilled with
 * `compilePerspectiveForkPrompt({ draft_path }, dim)`.
 */
import { useWorkbench } from '../store.ts';
import { openBranchDraft, saveBranchQuestionText } from '../lib/canvas-draft-store.ts';
import type { ReviewDimension } from '../lib/academic/contracts.ts';
import {
  ALL_REVIEW_DIMENSIONS,
  compilePerspectiveForkPrompt,
} from '../lib/academic/revision-invariance.ts';
import {
  getAcademicSpecialtyCopy,
  localizeReviewDimension,
} from '../lib/canvas-specialty-i18n.ts';
import type { WorkbenchNodeData } from '../lib/model.ts';

const PAPER_DRAFT_CMD_RE = /^\s*\/paper-draft\b/i;
const MENTION_MD_RE = /@(?:"([^"\n]+\.md)"|([^\s"'`<>]+\.md))/i;

export function resolvePaperDraftPath(data: WorkbenchNodeData): string | null {
  if (Array.isArray(data.paperReviews) && data.paperReviews.length > 0) {
    return null;
  }
  if (data.dshTurnState === 'running' || data.dshTurnState === 'waiting') {
    return null;
  }
  const hasCompletedOutput = data.dshTurnState === 'completed' || Boolean(data.response?.trim());
  if (!hasCompletedOutput) {
    return null;
  }

  const isPaperDraftCommand = PAPER_DRAFT_CMD_RE.test(data.question ?? '');
  const hasNonDraftAcademicCard =
    (Array.isArray(data.literatureAudits) && data.literatureAudits.length > 0)
    || (Array.isArray(data.analysisCharts) && data.analysisCharts.length > 0);

  const mdArtifacts = Array.isArray(data.academicArtifacts)
    ? data.academicArtifacts.filter(
      item =>
        item
        && typeof item.workspace_path === 'string'
        && /\.md$/i.test(item.workspace_path.trim())
        && item.kind !== 'review_memo',
    )
    : [];

  const preferredArtifact =
    mdArtifacts.find(item => /\.humanized\.md$/i.test(item.workspace_path.trim()))
    ?? mdArtifacts[0];

  if (preferredArtifact && (isPaperDraftCommand || !hasNonDraftAcademicCard)) {
    return preferredArtifact.workspace_path.trim();
  }

  if (isPaperDraftCommand) {
    const fromResponse = MENTION_MD_RE.exec(data.response ?? '');
    const fromQuestion = MENTION_MD_RE.exec(data.question ?? '');
    const matched = fromResponse?.[1] ?? fromResponse?.[2] ?? fromQuestion?.[1] ?? fromQuestion?.[2];
    return matched ? matched.trim() : 'draft.md';
  }

  return null;
}

export function DraftPerspectiveForkBar({
  nodeId,
  data,
  variant = 'compact',
  readOnly: readOnlyProp,
}: {
  nodeId: string;
  data: WorkbenchNodeData;
  variant?: 'compact' | 'drawer';
  readOnly?: boolean;
}) {
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale);
  const storeReadOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(readOnlyProp || storeReadOnly || data.archived);
  const notify = useWorkbench(state => state.notify);
  const draftPath = resolvePaperDraftPath(data);
  if (!draftPath) return null;

  const handleFork = (dimension: ReviewDimension) => {
    if (readOnly) return;
    try {
      const prompt = compilePerspectiveForkPrompt({ draft_path: draftPath }, dimension);
      const childId = openBranchDraft(nodeId);
      saveBranchQuestionText(childId, prompt);
      useWorkbench.getState().updateNodeData(
        childId,
        { dshPreset: 'standard', forceFork: true },
        false,
      );
      notify('success', copy.review.notifyForked(localizeReviewDimension(dimension, locale).label));
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    }
  };

  return (
    <section
      className={`wb-rev-fork-bar${variant === 'compact' ? ' is-compact' : ''} nodrag nopan`}
      data-draft-fork-bar=""
      data-draft-fork-path={draftPath}
      aria-label={copy.draftFork.aria}
      onClick={event => event.stopPropagation()}
    >
      <div className="wb-rev-fork-label">
        {copy.draftFork.label(draftPath)}
      </div>
      <div className="wb-rev-fork-btns">
        {ALL_REVIEW_DIMENSIONS.map(dim => {
          const dimMeta = localizeReviewDimension(dim, locale);
          return (
            <button
              key={dim}
              type="button"
              className="wb-toolbar-btn"
              data-draft-fork-dimension={dim}
              disabled={readOnly}
              title={dimMeta.description}
              onClick={event => {
                event.stopPropagation();
                handleFork(dim);
              }}
            >
              {dimMeta.shortLabel}
            </button>
          );
        })}
      </div>
    </section>
  );
}
