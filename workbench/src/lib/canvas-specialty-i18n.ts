/**
 * Barrel re-export for low-frequency Canvas Mode specialty bilingual (`zh` / `en`)
 * localization modules (Spec #218 / ADR-0027 / Ticket #223).
 *
 * Domain dictionaries live under `workbench/src/lib/canvas-i18n/` so each surface
 * family remains cohesive and maintainable while preserving existing import paths.
 */
export {
  formatAuthorsBriefLocalized,
  formatRevisionInvarianceSummary,
  getAcademicSpecialtyCopy,
  localizeCitationAuditStatus,
  localizeReviewDimension,
  localizeReviewScope,
} from "./canvas-i18n/academic.ts";
export {
  getDiagnosticLoopCopy,
  getTriageAndPromotionCopy,
  getWorkItemCardCopy,
  localizeDiagnosticCleanupLabel,
  localizeDiagnosticPhaseMeta,
  localizeDiagnosticReproKind,
} from "./canvas-i18n/work-items.ts";
export {
  getExecutionAndDeliveryCopy,
  getSpecWorkflowCopy,
  getWayfinderCopy,
} from "./canvas-i18n/workflow-panels.ts";
export { getCollabAndGatesCopy } from "./canvas-i18n/collab-gates.ts";
export { getWorkspaceDialogCopy } from "./canvas-i18n/workspace-dialogs.ts";
