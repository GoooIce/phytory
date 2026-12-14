import type { ReactNode } from 'react';
import type { WorkbenchNode } from '../model.ts';
import type { MaterialsHost } from './host.ts';

export type MaterialKind =
  | 'folder'
  | 'pdf'
  | 'html'
  | 'docx'
  | 'pptx'
  | 'table'
  | 'excel'
  | 'markdown'
  | 'text'
  | 'image'
  | 'audio'
  | 'video'
  | 'model3d'
  | 'database'
  | 'file';

export type MaterialViewMode = 'compact' | 'expanded' | 'fullscreen';

export type WorkspacePathStatus = 'matched' | 'ambiguous' | 'unmatched' | 'missing';

export type MaterialSourceOrigin = 'workspace-ref' | 'imported-copy' | 'local-preview';

export interface MaterialPageRange {
  /** 1-based inclusive start page or slide number */
  start: number;
  /** 1-based inclusive end page or slide number */
  end: number;
}

export interface MaterialStructuralRange {
  pageRanges?: MaterialPageRange[];
  activeSheet?: string;
}

export interface MaterialOutlineItem {
  id: string;
  title: string;
  level: number;
  page?: number;
  slide?: number;
  line?: number;
}

export interface MaterialStaleColumnNotice {
  sheet: string;
  missingColumns: string[];
  detectedAt: string;
}

export type Model3dFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'pdb' | 'cif';

export type DatabaseFormat = 'sqlite' | 'db' | 'duckdb' | 'parquet';
export type DatabaseEngine = 'sqlite' | 'duckdb' | 'parquet';

export interface DatabaseColumnMeta {
  name: string;
  type: string;
  nullable?: boolean;
  primaryKey?: boolean;
}

export interface DatabaseTableMeta {
  name: string;
  kind?: 'table' | 'view' | 'file';
  rowCount: number | null;
  columns: DatabaseColumnMeta[];
}

export interface DatabaseSummaryMeta {
  format: DatabaseFormat;
  engine: DatabaseEngine;
  tables: DatabaseTableMeta[];
  truncated?: boolean;
  warnings?: string[];
  probeError?: string;
  probedPath?: string;
}

export interface DatabaseTableSelection {
  table: string;
  columns?: string[];
}

export interface Model3dBounds {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
}

export interface Model3dSummaryMeta {
  format: Model3dFormat;
  category: 'mesh' | 'molecule';
  title?: string;
  vertexCount?: number;
  faceCount?: number;
  meshCount?: number;
  atomCount?: number;
  bondCount?: number;
  residueCount?: number;
  chains?: string[];
  elements?: string[];
  bounds?: Model3dBounds;
  oversized?: boolean;
  truncated?: boolean;
  warning?: string;
  parseError?: string;
}

export interface TableSheetProfile {
  headerVersion: 1;
  sheetName?: string;
  header: string[];
  columns: number;
  rows: string[][];
  rowCount: number;
  warnings: number;
  fieldPositions?: number[];
  /** True when computed from a bounded-prefix streaming sample of a larger CSV/TSV file. */
  sampled?: boolean;
  /** Estimated total data rows when sampled from a bounded prefix. */
  estimatedRowCount?: number;
}

export interface TableColumnSelection {
  sheet: string;
  indices: number[];
  /** Optional frozen column names aligned 1-to-1 with `indices` at selection time for drift detection. */
  headers?: string[];
}

export interface FrozenTableCitation {
  nodeId: string;
  entryId?: string;
  name: string;
  sheetName?: string;
  fieldPositions: number[];
  header: string[];
  rowCount: number;
}

export interface MaterialEntry {
  id: string;
  name: string;
  path: string;
  kind: Exclude<MaterialKind, 'folder'>;
  size: number;
  mimeType?: string;
  handleId?: string;
  fileVersion?: string;
  encoding?: string;
  companionCachePath?: string;
  outline?: MaterialOutlineItem[];
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  wordCount?: number;
  tableCount?: number;
  structuralRange?: MaterialStructuralRange;
  /** Additive M2/M4 summary caches preserved on the entry */
  profile?: TableSheetProfile;
  sheets?: TableSheetProfile[];
  columnSelections?: TableColumnSelection[];
  staleColumns?: MaterialStaleColumnNotice[];
  legacyFormat?: 'xls' | 'doc' | 'ppt';
  parseError?: string;
  model3d?: Model3dSummaryMeta;
  database?: DatabaseSummaryMeta;
  dbSelections?: DatabaseTableSelection[];
}

export interface MaterialReaderState {
  entryId?: string | null;
  pages?: Record<string, number>;
  activeSheet?: string;
  scrollTop?: number;
}

export interface MaterialReferenceMetadata {
  sourceOrigin?: MaterialSourceOrigin;
  workspacePath?: string;
  workspacePathStatus?: WorkspacePathStatus;
  workspacePathCandidates?: string[];
  fileVersion?: string;
  encoding?: string;
  companionCachePath?: string;
  structuralRange?: MaterialStructuralRange;
  outline?: MaterialOutlineItem[];
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  wordCount?: number;
  tableCount?: number;
  staleColumns?: MaterialStaleColumnNotice[];
  entries?: MaterialEntry[];
  reader?: MaterialReaderState;
  columnSelections?: TableColumnSelection[];
  dbSelections?: DatabaseTableSelection[];
}

export interface MaterialCandidate {
  name: string;
  mimeType?: string;
  isDirectory?: boolean;
  kindHint?: MaterialKind;
  node?: WorkbenchNode;
  entry?: MaterialEntry;
}

export interface MaterialSummaryResult {
  kind: MaterialKind;
  title: string;
  mimeType?: string;
  size?: number;
  table?: { headers: string[]; rows: string[][]; totalRows: number; truncated: boolean };
  profile?: TableSheetProfile;
  sheets?: TableSheetProfile[];
  legacyFormat?: 'xls' | 'doc' | 'ppt';
  parseError?: string;
  clearedParseError?: boolean;
  text?: string;
  imageDataUrl?: string;
  fileVersion?: string;
  encoding?: string;
  encodingResolved?: boolean;
  companionCachePath?: string;
  outline?: MaterialOutlineItem[];
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  wordCount?: number;
  tableCount?: number;
  entries?: MaterialEntry[];
  warnings?: string[];
  model3d?: Model3dSummaryMeta;
  database?: DatabaseSummaryMeta;
}

export type SourceExcerptFormat = 'pdf' | 'md' | 'txt' | 'html' | 'docx' | 'pptx' | 'file';

export type SourceTextExcerptKind =
  | 'source-text'
  | 'pdf-text'
  | 'md-text'
  | 'txt-text'
  | 'html-text'
  | 'docx-text'
  | 'pptx-text';

export interface SourceExcerptAnchor {
  /** 1-based PDF page number. */
  page?: number;
  /** PDF normalized selection rectangles. */
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
  /** Legacy PDF single bounding rectangle. */
  rect?: { x: number; y: number; width: number; height: number };
  /** Heading ID (Markdown / HTML / DOCX). */
  headingId?: string;
  /** Heading text (Markdown / HTML / DOCX). */
  headingText?: string;
  /** Section title (HTML / DOCX / PPTX). */
  sectionTitle?: string;
  /** 1-based inclusive start line (TXT / Markdown source). */
  startLine?: number;
  /** 1-based inclusive end line (TXT / Markdown source). */
  endLine?: number;
  /** 1-based slide number (PPTX). */
  slideNumber?: number;
  /** Block/paragraph index (DOCX / HTML / MD). */
  blockIndex?: number;
  /** Short frozen quote snippet for fallback locating. */
  quote?: string;
}

export interface SourceHighlightTarget {
  /** Originating excerpt node ID for snapshot fallback. */
  excerptNodeId?: string;
  /** Folder child entry ID when excerpting from a folder card. */
  entryId?: string;
  /** Source format of the excerpt. */
  sourceKind?: SourceExcerptFormat;
  /** Original filename when the excerpt was created. */
  filename?: string;
  /** Frozen source content fingerprint (sha256) at excerpt creation time. */
  fileVersion?: string;
  /** Frozen text snapshot preserved for version-drift fallback. */
  snapshotText?: string;
  /** Frozen PNG data URL preserved for PDF image version-drift fallback. */
  image?: string;
  /** Structured jump-back location anchor. */
  anchor: SourceExcerptAnchor;
  /** Optional jump nonce to re-trigger scroll into view on repeated clicks. */
  nonce?: number;
}

export interface SourceReaderCardMemory {
  entryId?: string | null;
  page?: number;
  pages?: Record<string, number>;
  activeSheet?: string;
  scrollTop?: number;
  /** Format-specific reading view preference (e.g. 'rendered' | 'source' | 'static' | 'text'). */
  viewMode?: string;
}

export interface SourceReaderDegradationReport {
  code:
    | 'missing'
    | 'unreadable'
    | 'truncated'
    | 'encrypted'
    | 'corrupted'
    | 'legacy-binary'
    | 'unbound'
    | 'oversized'
    | 'unsupported';
  message: string;
  legacyFormat?: 'xls' | 'doc' | 'ppt';
}

export interface SourceReaderPluginContext {
  /** Active container mode of the single-instance Source Reader. */
  readerMode: 'drawer' | 'fullscreen';
  /** Active workspaceId bound to the canvas (for live disk reads & companion source-cache). */
  workspaceId?: string | null;
  /** Live fileVersion verified from disk or local store by the Source Reader. */
  liveFileVersion?: string;
  /** True when active sourceHighlight.fileVersion differs from liveFileVersion. */
  versionDrifted?: boolean;
  /** Active cross-format jump-back highlight. */
  sourceHighlight?: SourceHighlightTarget | null;
  /** Per-card remembered reading state (restored automatically across card switches). */
  readerMemory?: SourceReaderCardMemory;
  /** Update remembered reading state for this card. */
  onUpdateReaderMemory: (patch: Partial<SourceReaderCardMemory>, persistToNode?: boolean) => void;
  /** Refresh lightweight node skeleton metadata after live load (never stores full body text). */
  onRefreshMetadata: (patch: Partial<MaterialReferenceMetadata>) => void;
  /** Promote a folder child file into a standalone canvas Reference Source card. */
  onDetachFolderEntry?: (entry: MaterialEntry) => void;
  /** Open current source (or folder entry) with the system default application (omitted in read-only/archived views). */
  onOpenSystemApp?: (entry?: MaterialEntry) => Promise<void>;
  /** Trigger workspace binding dialog when a workspace-ref material is viewed on an unbound writable canvas. */
  onBindWorkspace?: () => void;
  /** Trigger path relocation when a workspace-ref material path is missing on a writable canvas. */
  onRelocatePath?: () => void;
  /** Report an unrecoverable parse/encryption/corruption failure for unified honest degradation. */
  onReportDegradation?: (failure: SourceReaderDegradationReport) => void;
  /** Create a cross-format text Source Excerpt card from a user selection in the reader. */
  onCreateTextExcerpt?: (capture: {
    sourceKind: SourceExcerptFormat;
    text: string;
    anchor: SourceExcerptAnchor;
  }) => string | null;
}

export interface MaterialPdfHighlight {
  entryId?: string;
  page: number;
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
  fileVersion?: string;
  filename?: string;
  image?: string;
}

export interface MaterialPreviewProps {
  nodeId: string;
  node: WorkbenchNode;
  viewMode: MaterialViewMode;
  paused?: boolean;
  entry?: MaterialEntry;
  entries?: MaterialEntry[];
  readOnly: boolean;
  projectId: string | null;
  workspaceId?: string | null;
  onSelectEntry?: (entryId: string | null) => void;
  renderChildEntry?: (entry: MaterialEntry, options?: { viewMode?: MaterialViewMode; paused?: boolean }) => ReactNode;
  onNotify?: (kind: 'info' | 'success' | 'error', text: string) => void;
  pdfHighlight?: MaterialPdfHighlight | null;
  sourceHighlight?: SourceHighlightTarget | null;
  readerContext?: SourceReaderPluginContext;
  onAfterExcerptSave?: () => void;
}

export interface MaterialReferenceContext {
  workspaceBound: boolean;
  activeEntry?: MaterialEntry;
  frozenColumns?: string[];
  frozenTable?: FrozenTableCitation;
  frozenTables?: FrozenTableCitation[];
}

export interface MaterialFormattedReference {
  mention: string;
  summary: string;
  isDirectory: boolean;
  resolvedPath: string;
  status: WorkspacePathStatus;
}

export type LegacyBinaryFormat = 'xls' | 'doc' | 'ppt';

export interface MaterialSkeletonReadSpec {
  supportsSkeleton: boolean;
  /** Max byte prefix/file size to read for skeleton extraction. */
  maxBytes: number;
  /** True for container formats (OOXML/XLSX) where truncated reads cannot parse ZIP central directory. */
  requiresCompleteBytes?: boolean;
}

export interface MaterialExtractSource {
  file?: File;
  /** Pre-read bounded bytes (from workspace host or caller buffer to avoid duplicate reads). */
  bytes?: Uint8Array;
  fileName?: string;
  mimeType?: string;
  size?: number;
  truncated?: boolean;
  entry?: MaterialEntry;
  files?: Array<{ file: File; path: string; handleId: string }>;
}

export interface MaterialExtractContext {
  maxPreviewBytes?: number;
  workspaceId?: string;
  sourcePath?: string;
  fileVersion?: string;
  host?: MaterialsHost;
}

export interface MaterialPlugin {
  readonly id: string;
  readonly kind: MaterialKind;
  /** Higher priority wins; generic 'file' fallback uses 0. */
  readonly priority: number;
  readonly label: string;
  match(candidate: MaterialCandidate): boolean;
  /** Optional sub-kind refinement (e.g., table plugin returns 'excel' for .xlsx/.xls, 'table' for .csv/.tsv). */
  classifyKind?(candidate: MaterialCandidate): MaterialKind;
  /** Detect legacy binary sub-formats (.xls/.doc/.ppt) without parallel extension switches. */
  detectLegacyFormat?(candidate: Pick<MaterialCandidate, 'name' | 'mimeType' | 'entry' | 'node'>): LegacyBinaryFormat | undefined;
  /** Declare bounded read-cap & completeness requirement for workspace/File skeleton extraction. */
  getSkeletonReadSpec?(candidate: Pick<MaterialCandidate, 'name' | 'mimeType' | 'kindHint' | 'entry' | 'node'>): MaterialSkeletonReadSpec;
  /** Check whether an existing node still needs lazy skeleton / companion cache hydration. */
  isSkeletonComplete?(node: WorkbenchNode, options?: { drifted?: boolean }): boolean;
  extractSummary(
    source: MaterialExtractSource,
    context?: MaterialExtractContext,
  ): Promise<MaterialSummaryResult> | MaterialSummaryResult;
  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference;
  /** Optional compact reference lines emitted by folderMaterialPlugin for non-active selected child entries. */
  formatSelectedEntryLines?(node: WorkbenchNode, entry: MaterialEntry): string[];
}
