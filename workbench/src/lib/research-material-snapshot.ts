import { sha256 } from '@noble/hashes/sha2.js';
import { readStoredMaterialFile } from './local-material-storage.ts';
import { formatDshFileMention } from './materials/mention.ts';
import { collectStandaloneFrozenTables, freezeTableCitation, resolveSelectedIndices } from './materials/plugins/table.ts';
import { readReferenceSourceMetadata } from './materials/reference-lifecycle.ts';
import { defaultMaterialRegistry } from './materials/registry.ts';
import type { FrozenTableCitation, MaterialEntry, MaterialKind, MaterialStructuralRange, TableSheetProfile, WorkspacePathStatus } from './materials/types.ts';
import type { WorkbenchNode } from './model.ts';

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

    const meta = readReferenceSourceMetadata(node);
    const isFolder = meta.isFolder;
    const name = meta.title;
    const legacySelectedColumns = meta.legacySelectedColumns;

    const plugin = defaultMaterialRegistry.resolve({
      name,
      mimeType: meta.mimeType,
      isDirectory: isFolder,
      kindHint: meta.kind,
      node,
    });
    const activeEntry = isFolder ? activeFolderEntry(node) : undefined;
    const entryMeta = activeEntry ? readReferenceSourceMetadata(node, activeEntry) : undefined;
    const targetProfile: TableSheetProfile | undefined = entryMeta ? entryMeta.profile : meta.profile;
    const targetSelections = entryMeta ? entryMeta.columnSelections : meta.columnSelections;
    const isTableTarget = (entryMeta ? (entryMeta.kind === 'table' || entryMeta.kind === 'excel') : (meta.kind === 'table' || meta.kind === 'excel'));
    const frozenTable = isTableTarget && targetProfile && meta.legacyFormat !== 'xls' && entryMeta?.legacyFormat !== 'xls'
      ? freezeTableCitation(
          node.id,
          activeEntry?.name ?? name,
          targetProfile,
          resolveSelectedIndices(targetProfile, targetSelections, activeEntry || targetSelections !== undefined ? undefined : legacySelectedColumns),
          activeEntry?.id,
        )
      : undefined;
    const previewForCollect = node.data.materialPreview as Parameters<typeof collectStandaloneFrozenTables>[2];
    const standaloneFrozenTables = !isFolder && isTableTarget && meta.legacyFormat !== 'xls'
      ? collectStandaloneFrozenTables(node.id, name, previewForCollect, targetSelections)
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

    const pageCount = entryMeta ? entryMeta.pageCount : (!isFolder ? meta.pageCount : undefined);
    const structuralRange = entryMeta ? entryMeta.structuralRange : (!isFolder ? meta.structuralRange : undefined);
    const handleId = meta.handleId;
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
          materialKind: meta.kind,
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
      const entries = meta.entries;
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
      materialKind: meta.kind,
      ...(effectiveStandaloneFrozenTable ? { frozenTable: effectiveStandaloneFrozenTable } : {}),
      ...(effectiveStandaloneFrozenTables ? { frozenTables: effectiveStandaloneFrozenTables } : {}),
      ...(structuralRange ? { structuralRange } : {}),
      ...(typeof pageCount === 'number' && pageCount > 0 ? { pageCount } : {}),
      ...(meta.fileVersion ? { version: meta.fileVersion } : {}),
    });
  }
  return result;
}
