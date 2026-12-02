import { sha256 } from '@noble/hashes/sha2.js';
import type { CanvasMaterialPreview } from './canvas-material-import.ts';
import { readStoredMaterialFile } from './local-material-storage.ts';
import { formatDshFileMention } from './materials/mention.ts';
import { collectStandaloneFrozenTables, freezeTableCitation, resolveSelectedIndices } from './materials/plugins/table.ts';
import { defaultMaterialRegistry } from './materials/registry.ts';
import type { FrozenTableCitation, MaterialEntry, MaterialKind, MaterialStructuralRange, TableSheetProfile, WorkspacePathStatus } from './materials/types.ts';
import type { WorkbenchNode } from './model.ts';
import { readResearchFileReference } from './research-file.ts';
import { readLocalPdfReference } from './research-pdf.ts';

export type ResearchMaterialSnapshot =
  | {
      kind: 'file-ref';
      nodeId: string;
      name: string;
      mention: string;
      summary: string;
      resolvedPath: string;
      pathStatus: WorkspacePathStatus;
      isDirectory: boolean;
      selectedColumns: string[];
      materialKind?: MaterialKind;
      frozenTable?: FrozenTableCitation;
      frozenTables?: FrozenTableCitation[];
      structuralRange?: MaterialStructuralRange;
      pageCount?: number;
      version?: string;
      entryCount?: number;
    }
  | { kind: 'unavailable'; nodeId: string; name: string; mention?: string; explanation: string; selectedColumns: string[] }
  | { kind: 'excerpt'; nodeId: string; text: string; provenance: unknown; persistedPath?: string; mention?: string };

async function hashHandleIfPresent(handleId: string): Promise<string> {
  const file = await readStoredMaterialFile(handleId);
  if (!file) throw new Error('missing handle');
  const bytes = new Uint8Array(await file.arrayBuffer());
  return [...sha256(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
}

function activeFolderEntry(node: WorkbenchNode): MaterialEntry | undefined {
  const entryId = node.data.reader?.entryId;
  if (!entryId || !Array.isArray(node.data.entries)) return undefined;
  return (node.data.entries as MaterialEntry[]).find(item => item.id === entryId);
}

function resolveEntryProfileForSheet(entry: MaterialEntry, sheetKey: string): TableSheetProfile | undefined {
  if (Array.isArray(entry.sheets)) {
    const matched = entry.sheets.find(s => (s.sheetName ?? '') === sheetKey);
    if (matched) return matched;
  }
  if (entry.profile && ((entry.profile.sheetName ?? '') === sheetKey || !Array.isArray(entry.sheets) || entry.sheets.length === 0)) {
    return entry.profile;
  }
  return undefined;
}

function collectFolderFrozenTables(nodeId: string, entries: MaterialEntry[]): FrozenTableCitation[] {
  const out: FrozenTableCitation[] = [];
  for (const entry of entries) {
    if ((entry.kind !== 'table' && entry.kind !== 'excel') || entry.legacyFormat === 'xls') continue;
    const selections = (entry.columnSelections ?? []).filter(
      sel => Array.isArray(sel?.indices) && sel.indices.length > 0,
    );
    for (const sel of selections) {
      const sheetProfile = resolveEntryProfileForSheet(entry, sel.sheet);
      if (!sheetProfile) continue;
      const validIndices = resolveSelectedIndices(sheetProfile, [sel], undefined);
      if (validIndices.length === 0) continue;
      const computed = freezeTableCitation(nodeId, entry.name, sheetProfile, validIndices, entry.id);
      if (computed.header.length > 0) {
        out.push(computed);
      }
    }
  }
  return out;
}

/** Resolve only the explicitly selected materials using zero-upload @path + structured summary. */
export async function snapshotResearchMaterials(
  nodes: WorkbenchNode[],
  sourceIds: string[],
  options: { workspaceId?: string } = {},
): Promise<ResearchMaterialSnapshot[]> {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const result: ResearchMaterialSnapshot[] = [];

  for (const nodeId of [...new Set(sourceIds)]) {
    const node = byId.get(nodeId);
    if (!node) continue;

    const value = node.data.researchExcerpt;
    if (value && typeof value === 'object') {
      const excerpt = value as Record<string, unknown>;
      const excerptKind = String(excerpt.kind ?? '');
      if (['answer-text', 'answer-image', 'answer-chart', 'pdf-text', 'pdf-image', 'source-text', 'md-text', 'txt-text', 'html-text', 'docx-text', 'pptx-text'].includes(excerptKind)) {
        const persistedPath = typeof excerpt.persistedPath === 'string' && excerpt.persistedPath.trim()
          ? excerpt.persistedPath.trim()
          : undefined;
        const mention = persistedPath ? formatDshFileMention(persistedPath, false) : undefined;
        const cleanProvenance = structuredClone(value) as Record<string, unknown>;
        if ('image' in cleanProvenance && persistedPath) {
          delete cleanProvenance.image;
        }
        result.push({
          kind: 'excerpt',
          nodeId,
          text: node.data.question,
          provenance: cleanProvenance,
          ...(persistedPath ? { persistedPath } : {}),
          ...(mention ? { mention } : {}),
        });
        continue;
      }
    }

    if (node.data.kind !== 'file') continue;

    const pdf = readLocalPdfReference(node.data.researchFile);
    const file = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const isFolder = preview?.kind === 'folder'
      || (node.data.researchFile as { kind?: string } | undefined)?.kind === 'local-folder'
      || Array.isArray(node.data.entries);
    const name = pdf?.name ?? file?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'material';
    const legacySelectedColumns = file ? [...file.selectedColumns] : [];

    const plugin = defaultMaterialRegistry.resolve({
      name,
      mimeType: file?.mimeType ?? preview?.mimeType,
      isDirectory: isFolder,
      kindHint: isFolder ? 'folder' : pdf ? 'pdf' : undefined,
      node,
    });
    const activeEntry = isFolder ? activeFolderEntry(node) : undefined;
    const targetProfile: TableSheetProfile | undefined = activeEntry
      ? activeEntry.profile
      : preview?.profile;
    const targetSelections = activeEntry
      ? activeEntry.columnSelections
      : node.data.columnSelections;
    const isTableTarget = (activeEntry ? (activeEntry.kind === 'table' || activeEntry.kind === 'excel') : (plugin.kind === 'table' || preview?.kind === 'excel'));
    const frozenTable = isTableTarget && targetProfile && !preview?.legacyFormat && activeEntry?.legacyFormat !== 'xls'
      ? freezeTableCitation(
          node.id,
          activeEntry?.name ?? name,
          targetProfile,
          resolveSelectedIndices(targetProfile, targetSelections, activeEntry || targetSelections !== undefined ? undefined : legacySelectedColumns),
          activeEntry?.id,
        )
      : undefined;
    const standaloneFrozenTables = !isFolder && isTableTarget && !preview?.legacyFormat
      ? collectStandaloneFrozenTables(node.id, name, preview, targetSelections)
      : [];
    const useActiveStandaloneFrozen = Boolean(
      frozenTable && (frozenTable.header.length > 0 || standaloneFrozenTables.length === 0),
    );
    const effectiveStandaloneFrozenTables = !isFolder && standaloneFrozenTables.length > 0
      ? (useActiveStandaloneFrozen && frozenTable
          ? [
              frozenTable,
              ...standaloneFrozenTables.filter(
                ft => (ft.sheetName ?? '') !== (frozenTable.sheetName ?? ''),
              ),
            ]
          : standaloneFrozenTables)
      : undefined;
    const effectiveStandaloneFrozenTable = !isFolder
      ? (useActiveStandaloneFrozen ? frozenTable : standaloneFrozenTables[0])
      : frozenTable;
    const selectedColumns = !isFolder && effectiveStandaloneFrozenTables
      ? [...new Set(effectiveStandaloneFrozenTables.flatMap(ft => ft.header))]
      : frozenTable
        ? [...frozenTable.header]
        : targetSelections !== undefined
          ? []
          : legacySelectedColumns;
    const formatted = plugin.formatReference(node, {
      workspaceBound: Boolean(options.workspaceId),
      ...(activeEntry ? { activeEntry } : {}),
      ...(effectiveStandaloneFrozenTable ? { frozenTable: effectiveStandaloneFrozenTable } : {}),
      ...(effectiveStandaloneFrozenTables ? { frozenTables: effectiveStandaloneFrozenTables } : {}),
    });

    const pageCount = activeEntry?.pageCount ?? (!isFolder ? (node.data.pageCount ?? preview?.pageCount) : undefined);
    const structuralRange = activeEntry?.structuralRange ?? (!isFolder ? node.data.structuralRange : undefined);
    const handleId = pdf?.handleId ?? file?.handleId;
    if (handleId) {
      try {
        const version = await hashHandleIfPresent(handleId);
        result.push({
          kind: 'file-ref',
          nodeId,
          name,
          mention: formatted.mention,
          summary: formatted.summary,
          resolvedPath: formatted.resolvedPath,
          pathStatus: formatted.status,
          isDirectory: formatted.isDirectory,
          selectedColumns,
          materialKind: preview?.kind ?? plugin.kind,
          ...(effectiveStandaloneFrozenTable ? { frozenTable: effectiveStandaloneFrozenTable } : {}),
          ...(effectiveStandaloneFrozenTables ? { frozenTables: effectiveStandaloneFrozenTables } : {}),
          ...(structuralRange ? { structuralRange } : {}),
          ...(typeof pageCount === 'number' && pageCount > 0 ? { pageCount } : {}),
          version,
        });
      } catch {
        result.push({
          kind: 'unavailable',
          nodeId,
          name,
          mention: formatted.mention,
          explanation: `本轮无法读取${name}`,
          selectedColumns,
        });
      }
      continue;
    }

    if (isFolder) {
      const entries = (Array.isArray(node.data.entries) ? node.data.entries : []) as MaterialEntry[];
      const handleIds = entries.map(item => item.handleId).filter((id): id is string => typeof id === 'string' && id.length > 0);
      if (handleIds.length > 0) {
        let missing = false;
        for (const entryHandleId of handleIds) {
          const found = await readStoredMaterialFile(entryHandleId).catch(() => null);
          if (!found) {
            missing = true;
            break;
          }
        }
        if (missing) {
          result.push({
            kind: 'unavailable',
            nodeId,
            name,
            mention: formatted.mention,
            explanation: `本轮无法读取${name}中的部分子文件`,
            selectedColumns: [],
          });
          continue;
        }
      }
      const folderFrozenTables = collectFolderFrozenTables(node.id, entries);
      const useActiveFrozenTable = Boolean(
        frozenTable && (frozenTable.header.length > 0 || folderFrozenTables.length === 0),
      );
      const effectiveFrozenTables = useActiveFrozenTable && frozenTable
        ? [
            frozenTable,
            ...folderFrozenTables.filter(
              ft => !(ft.entryId === frozenTable.entryId && (ft.sheetName ?? '') === (frozenTable.sheetName ?? '')),
            ),
          ]
        : folderFrozenTables;
      const effectiveFrozenTable = useActiveFrozenTable && frozenTable
        ? frozenTable
        : effectiveFrozenTables[0];
      const folderSelectedColumns = [...new Set(effectiveFrozenTables.flatMap(ft => ft.header))];
      result.push({
        kind: 'file-ref',
        nodeId,
        name,
        mention: formatted.mention,
        summary: formatted.summary,
        resolvedPath: formatted.resolvedPath,
        pathStatus: formatted.status,
        isDirectory: true,
        selectedColumns: folderSelectedColumns,
        materialKind: 'folder',
        ...(effectiveFrozenTable ? { frozenTable: effectiveFrozenTable } : {}),
        ...(effectiveFrozenTables.length > 0 ? { frozenTables: effectiveFrozenTables } : {}),
        entryCount: entries.length,
      });
      continue;
    }

    result.push({
      kind: 'file-ref',
      nodeId,
      name,
      mention: formatted.mention,
      summary: formatted.summary,
      resolvedPath: formatted.resolvedPath,
      pathStatus: formatted.status,
      isDirectory: formatted.isDirectory,
      selectedColumns,
      materialKind: preview?.kind ?? plugin.kind,
      ...(effectiveStandaloneFrozenTable ? { frozenTable: effectiveStandaloneFrozenTable } : {}),
      ...(effectiveStandaloneFrozenTables ? { frozenTables: effectiveStandaloneFrozenTables } : {}),
      ...(structuralRange ? { structuralRange } : {}),
      ...(typeof pageCount === 'number' && pageCount > 0 ? { pageCount } : {}),
      ...(node.data.fileVersion ? { version: node.data.fileVersion } : {}),
    });
  }
  return result;
}
