import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { formatDshFileMention } from '../mention.ts';
import { defaultMaterialRegistry } from '../registry.ts';
import type {
  MaterialCandidate,
  MaterialEntry,
  MaterialFormattedReference,
  MaterialKind,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialSummaryResult,
} from '../types.ts';
import { resolveNodeWorkspacePath } from '../workspace-match.ts';

export function readFolderEntries(node: WorkbenchNode): MaterialEntry[] {
  if (Array.isArray(node.data.entries)) {
    return node.data.entries as MaterialEntry[];
  }
  const rf = node.data.researchFile as { kind?: string; entries?: unknown } | undefined;
  if (rf?.kind === 'local-folder' && Array.isArray(rf.entries)) {
    return rf.entries as MaterialEntry[];
  }
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  if (preview?.kind === 'folder' && Array.isArray(preview.entries)) {
    return preview.entries.map((item, idx) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `entry-${idx}`,
      name: typeof item.name === 'string' && item.name ? item.name : (item.path.split('/').pop() ?? item.path),
      path: item.path,
      kind: (typeof item.kind === 'string' ? item.kind : 'file') as MaterialEntry['kind'],
      size: typeof item.size === 'number' ? item.size : 0,
      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      ...(typeof item.handleId === 'string' ? { handleId: item.handleId } : {}),
    }));
  }
  return [];
}

export function folderTitle(node: WorkbenchNode): string {
  const preview = node.data.materialPreview as { title?: unknown } | undefined;
  if (typeof preview?.title === 'string' && preview.title) return preview.title;
  const rf = node.data.researchFile as { name?: unknown } | undefined;
  if (typeof rf?.name === 'string' && rf.name) return rf.name;
  return node.data.attachmentNames[0] || node.data.question.split('\n')[0] || '文件夹';
}

function stripOuterBrackets(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function resolveChildPlugin(entry: MaterialEntry): MaterialPlugin {
  return defaultMaterialRegistry.resolve({
    name: entry.name,
    mimeType: entry.mimeType,
    kindHint: entry.kind,
    entry,
  });
}

function collectSelectedFolderEntryLines(
  node: WorkbenchNode,
  entries: MaterialEntry[],
  excludeEntryId?: string,
): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    if (excludeEntryId && entry.id === excludeEntryId) continue;
    const childPlugin = resolveChildPlugin(entry);
    if (typeof childPlugin.formatSelectedEntryLines === 'function') {
      lines.push(...childPlugin.formatSelectedEntryLines(node, entry));
    }
  }
  return lines;
}

export const folderMaterialPlugin: MaterialPlugin = {
  id: 'folder',
  kind: 'folder',
  priority: 100,
  label: '文件夹',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.isDirectory === true || candidate.kindHint === 'folder') return true;
    const node = candidate.node;
    if (!node) return false;
    const preview = node.data.materialPreview as { kind?: unknown } | undefined;
    const rf = node.data.researchFile as { kind?: unknown } | undefined;
    return preview?.kind === 'folder' || rf?.kind === 'local-folder' || Array.isArray(node.data.entries);
  },

  extractSummary(source): MaterialSummaryResult {
    const entries: MaterialEntry[] = (source.files ?? []).map(item => ({
      id: crypto.randomUUID(),
      name: item.file.name,
      path: item.path,
      kind: defaultMaterialRegistry.classify({
        name: item.file.name,
        mimeType: item.file.type,
      }) as Exclude<MaterialKind, 'folder'>,
      size: item.file.size,
      ...(item.file.type ? { mimeType: item.file.type } : {}),
      handleId: item.handleId,
    }));
    const firstRoot = entries[0]?.path.split('/')[0] || '文件夹';
    return {
      kind: 'folder',
      title: firstRoot,
      entries,
    };
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const title = folderTitle(node);
    const entries = readFolderEntries(node);
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, title);
    const mention = formatDshFileMention(resolvedPath, true);
    const sampleLimit = 20;
    const samplePaths = entries.slice(0, sampleLimit).map(item => item.path).join('、');
    const overflow = entries.length > sampleLimit ? ` 等共 ${entries.length} 个文件` : '';
    const statusHint = status === 'unmatched' ? '（未匹配工作区路径，使用目录名）' : status === 'ambiguous' ? '（工作区存在同名目录，使用目录名）' : '';
    const baseSummary = entries.length === 0
      ? `[文件夹 ${title}，共 0 个文件（空文件夹）${statusHint}]`
      : `[文件夹 ${title}，共 ${entries.length} 个文件；清单：${samplePaths}${overflow}${statusHint}]`;
    const selectedEntryLines = collectSelectedFolderEntryLines(node, entries, context.activeEntry?.id);

    if (context.activeEntry) {
      const ae = context.activeEntry;
      const childPath = resolveNodeWorkspacePath(node, ae.path, ae);
      const childMention = formatDshFileMention(childPath.resolvedPath, false);
      const frozen = context.frozenTable && (!context.frozenTable.entryId || context.frozenTable.entryId === ae.id)
        ? context.frozenTable
        : undefined;
      const childPlugin = resolveChildPlugin(ae);
      const childRef = childPlugin.formatReference(node, {
        ...context,
        activeEntry: ae,
        frozenTable: frozen,
      });
      const childLines = childRef.summary.split('\n').map(line => line.trim()).filter(Boolean);
      const childMeta = childLines.length > 0 ? stripOuterBrackets(childLines[0]) : `${ae.kind}`;
      const activeExtraLines = childLines.slice(1).map(
        extraLine => `已选子文件引用：${childMention}（${stripOuterBrackets(extraLine)}）`,
      );
      return {
        mention,
        summary: [baseSummary, `当前展开子文件：${childMention}（${childMeta}）`, ...activeExtraLines, ...selectedEntryLines].join('\n'),
        isDirectory: true,
        resolvedPath,
        status,
      };
    }

    return {
      mention,
      summary: selectedEntryLines.length > 0 ? [baseSummary, ...selectedEntryLines].join('\n') : baseSummary,
      isDirectory: true,
      resolvedPath,
      status,
    };
  },
};
