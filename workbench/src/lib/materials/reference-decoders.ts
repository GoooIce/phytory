export interface ResearchLocalFile {
  version: 1;
  kind: 'local-file';
  handleId: string;
  name: string;
  mimeType?: string;
  size?: number;
  mode: 'copy' | 'handle';
  selectedColumns: string[];
}

export function readResearchFileReference(value: unknown): ResearchLocalFile | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Partial<ResearchLocalFile>;
  if (
    r.version !== 1
    || r.kind !== 'local-file'
    || typeof r.handleId !== 'string'
    || !r.handleId
    || typeof r.name !== 'string'
    || !r.name
    || (r.mode !== 'copy' && r.mode !== 'handle')
  ) {
    return null;
  }
  const selectedColumns = Array.isArray(r.selectedColumns)
    ? r.selectedColumns.filter((column): column is string => typeof column === 'string')
    : [];
  return {
    version: 1,
    kind: 'local-file',
    handleId: r.handleId,
    name: r.name,
    ...(typeof r.mimeType === 'string' ? { mimeType: r.mimeType } : {}),
    ...(typeof r.size === 'number' ? { size: r.size } : {}),
    mode: r.mode,
    selectedColumns,
  };
}

/** A browser-granted file handle or workspace reference, independent of a canvas or Agent session. */
export interface ResearchLocalPdf {
  version: 1;
  kind: 'local-pdf';
  handleId: string;
  name: string;
  size?: number;
  mode?: 'copy' | 'handle' | 'reference';
}

export function readLocalPdfReference(value: unknown): ResearchLocalPdf | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Partial<ResearchLocalPdf>;
  if (r.version !== 1 || r.kind !== 'local-pdf' || typeof r.name !== 'string' || r.name === '') {
    return null;
  }
  if (r.mode === 'reference') {
    return {
      version: 1,
      kind: 'local-pdf',
      handleId: typeof r.handleId === 'string' ? r.handleId : '',
      name: r.name,
      ...(typeof r.size === 'number' ? { size: r.size } : {}),
      mode: 'reference',
    };
  }
  if ((r.mode === undefined || r.mode === 'copy' || r.mode === 'handle') && typeof r.handleId === 'string' && r.handleId !== '') {
    return r as ResearchLocalPdf;
  }
  return null;
}
