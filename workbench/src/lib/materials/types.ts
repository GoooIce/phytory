import type { ReactNode } from 'react';
import type { WorkbenchNode } from '../model.ts';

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
}

export interface TableColumnSelection {
  sheet: string;
  indices: number[];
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
  /** Additive M2/M4 summary caches preserved on the entry */
  profile?: TableSheetProfile;
  sheets?: TableSheetProfile[];
  columnSelections?: TableColumnSelection[];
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
  text?: string;
  imageDataUrl?: string;
  fileVersion?: string;
  encoding?: string;
  companionCachePath?: string;
  outline?: MaterialOutlineItem[];
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  entries?: MaterialEntry[];
  warnings?: string[];
  model3d?: Model3dSummaryMeta;
  database?: DatabaseSummaryMeta;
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
  onSelectEntry?: (entryId: string | null) => void;
  renderChildEntry?: (entry: MaterialEntry, options?: { viewMode?: MaterialViewMode; paused?: boolean }) => ReactNode;
  onNotify?: (kind: 'info' | 'success' | 'error', text: string) => void;
  pdfHighlight?: MaterialPdfHighlight | null;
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

export interface MaterialExtractSource {
  file?: File;
  entry?: MaterialEntry;
  files?: Array<{ file: File; path: string; handleId: string }>;
}

export interface MaterialPlugin {
  readonly id: string;
  readonly kind: MaterialKind;
  /** Higher priority wins; generic 'file' fallback uses 0. */
  readonly priority: number;
  readonly label: string;
  match(candidate: MaterialCandidate): boolean;
  extractSummary(
    source: MaterialExtractSource,
    context?: { maxPreviewBytes?: number },
  ): Promise<MaterialSummaryResult> | MaterialSummaryResult;
  renderPreview(props: MaterialPreviewProps): ReactNode;
  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference;
}
