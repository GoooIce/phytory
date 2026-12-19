/**
 * Shared pure protocol contract for ADR-0016 / ADR-0020 / ADR-0034 / ADR-0036 / ADR-0039 Exploration
 * Stage (`探索舞台`) and Read-Only Stage Actions (`舞台动作`), keeping backward-compatible parsers
 * for historical frozen canvas nodes and saved-view payloads.
 *
 * Guarantees:
 * - Pure zero-dependency ESM module shared across browser workbench, host `workbench/dsh/`,
 *   and Node protocol tests.
 * - Strictly domain-neutral MIT base (ADR-0008); zero third-party UI framework brand strings.
 * - Strictly read-only & fail-closed on mutating SQL, multi-statement injection, comments hiding
 *   writes, undeclared filters, unregistered stage actions, or raw HTML/script payloads.
 *
 * Public barrel re-exporting cohesive pure-ESM submodules under `./report-stage/`.
 */
export {
  BASE_STAGE_ACTIONS,
  BASE_STAGE_VIEWS,
  DEFAULT_REPORT_QUERY_ROWS,
  FILTER_KEY_RE,
  FORBIDDEN_SQL_KEYWORDS,
  ISOLATED_PANEL_RETURN_EVENT_TYPES,
  MAX_CANVAS_REPLAY_CONTEXT_BYTES,
  MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES,
  MAX_ISOLATED_PANEL_MESSAGE_BYTES,
  MAX_REPORT_FILTERS,
  MAX_REPORT_QUERY_ROWS,
  MAX_SQL_IN_LIST_ITEMS,
  MAX_SQL_LENGTH,
  MAX_STAGE_BLOCKS,
  MAX_STAGE_CONTEXT_CHIP_BYTES,
  MAX_STAGE_VIEWS,
  MAX_VARIABLE_DICTIONARY_ENTRIES,
  REPORT_CARD_KINDS,
  REPORT_CARD_SPANS,
  REPORT_CARD_SPAN_COLS,
  REPORT_CARD_STATUSES,
  REPORT_FILTER_TYPES,
  REPORT_ID_RE,
  REPORT_LOCAL_DATA_EXTENSIONS,
  REPORT_STAGE_BLOCK_KINDS,
  REPORT_STAGE_EXTENDED_CHART_TYPES,
  SANDBOX_RETURN_MESSAGE_TYPES,
  STAGE_ACTION_SCHEMA_VERSION,
  STAGE_ACTION_TOOL_NAME,
  VIEW_SLUG_RE,
  WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION_V1,
  WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION,
  WORKSPACE_SAVED_VIEW_COMPAT_SCHEMA_VERSIONS,
  WORKSPACE_SAVED_VIEW_DECLARATIVE_SCHEMA_VERSION,
  canonicalizeReportFilters,
  containsUnsafeHtmlOrScript,
  engineForLocalReportPath,
  validateWorkspaceRelativeReportPath,
} from './report-stage/constants.mjs';

export {
  bindReadOnlyReportSql,
  filterMissingCodesForSqlColType,
} from './report-stage/sql.mjs';

export {
  DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT,
  MAX_VARIABLE_DICTIONARY_SLICE_LIMIT,
  filterVariableDictionaryEntries,
  matchesVariableDictionaryQuery,
  normalizeVariableDictionarySlice,
  resolveVariableMissingCodeDefs,
  resolveVariableMissingCodes,
  sliceVariableDictionary,
  validateAnalysisIndexManifest,
  validateFocusEntityObject,
  validateReportFilterDefs,
  validateReportFilterValues,
  validateReportSubscribesTo,
  validateSharedFiltersMap,
  validateVariableDictionary,
  validateVariableDictionarySlicePayload,
} from './report-stage/filters-and-dictionary.mjs';

export {
  validateStageViewDef,
  validateViewSlug,
  validateWorkspaceSavedView,
  validateWorkspaceStageConfig,
} from './report-stage/presets-and-views.mjs';

export {
  normalizeReportStageCard,
  validateKpiStripPayload,
  validateRankedCandidatesPayload,
  validateStageBlock,
  validateVariableDictionaryBlockPayload,
} from './report-stage/blocks-and-cards.mjs';
export { buildReportStageCardFromArtifact } from './generative-artifact-contract.mjs';
export { validateGenerativeLayoutPayload } from './phytory-ui-contract.mjs';

export {
  parseSandboxReturnMessage,
  validateCanvasReplayContext,
  validateStageAction,
  validateStageContextChipPayload,
} from './report-stage/actions-and-bridge.mjs';

export {
  CHART_TOOL_NAMES,
  buildChartArtifactCard,
  buildComposedReportArtifactCard,
  canonicalArtifactCardId,
  extractSessionArtifactCards,
  extractSessionStageOutputs,
  extractSessionToolOutputs,
  extractTextFromContent,
  normalizeChartToComposedReportAction,
  parseSessionLogJsonl,
  tryParseJsonObject,
  unwrapStageActionEnvelope,
} from './report-stage/session-log-decoder.mjs';
