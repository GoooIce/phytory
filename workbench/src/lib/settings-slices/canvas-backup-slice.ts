/**
 * Settings Domain Slice 6: Canvas Backup, Export & Read-Only Share Controller.
 *
 * Isolates IndexedDB snapshot reading, JSON/HTML export generation, XSS escaping,
 * Blob download handoff, and clipboard sharing behind `HostEnvironmentPort`.
 */
import { BRAND } from '../brand.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import { PROJECT_KEY_PREFIX, nodeLabel, type WorkbenchEdge, type WorkbenchNode } from '../model.ts';
import { buildReadOnlyLink } from '../readonly-link.ts';

export interface CanvasBackupContext {
  readonly source: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly tutorialActive: boolean;
  readonly nodes: readonly WorkbenchNode[];
  readonly edges: readonly WorkbenchEdge[];
}

export function countEvidenceNodes(nodes: readonly WorkbenchNode[]): number {
  return nodes.filter((node) => node.data.record !== null && node.data.record !== undefined).length;
}

export function resolveCanvasBackupLabel(
  input: Pick<CanvasBackupContext, 'projectName' | 'tutorialActive' | 'source'>,
  fallbackUntitled = '当前画布',
): string {
  return input.projectName ?? (input.tutorialActive ? '教程导览' : input.source === 'corpus' ? '默认画布' : fallbackUntitled);
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character);
}

export async function exportCanvasSnapshotJson(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<{
  filename: string;
  payload: Record<string, unknown>;
  statusMessage: string;
}> {
  const { source, projectId, projectName, nodes, edges } = input;
  const evidence = countEvidenceNodes(nodes);
  const raw = source === 'project' && projectId !== null
    ? await env.runtime.readCanvasSnapshot(PROJECT_KEY_PREFIX + projectId).catch(() => undefined)
    : undefined;
  const nowIso = env.runtime.now().toISOString();
  const payload = {
    schema_version: 1,
    exported_at: nowIso,
    project: { id: projectId, name: projectName, source },
    counts: { nodes: nodes.length, edges: edges.length, evidence },
    graph: raw === undefined
      ? { version: 1, state: { nodes, edges } }
      : raw,
  };
  const filename = `${BRAND.filePrefix}-canvas-${nowIso.slice(0, 10)}.json`;
  env.runtime.downloadText(filename, JSON.stringify(payload, null, 2), 'application/json');
  return {
    filename,
    payload,
    statusMessage: `已导出 ${nodes.length} 节点 / ${edges.length} 边 / ${evidence} 条证据。`,
  };
}

export function exportCanvasHtml(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  filename: string;
  html: string;
  statusMessage: string;
} {
  const { nodes, edges } = input;
  const evidence = countEvidenceNodes(nodes);
  const label = resolveCanvasBackupLabel(input, '当前画布');
  const rows = nodes.map((node) => {
    const record = node.data.record;
    return `<tr><td>${escapeHtml(node.id)}</td><td>${escapeHtml(nodeLabel(node.data))}</td><td>${escapeHtml(record?.summary ?? node.data.evidenceSummary)}</td><td>${escapeHtml(record?.validation?.state ?? node.data.validation ?? '')}</td></tr>`;
  }).join('\n');
  const html = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>${BRAND.displayName} 画布备份</title>
<style>body{font:14px/1.6 system-ui,sans-serif;margin:24px;color:#1f2937}table{border-collapse:collapse;width:100%}th,td{border:1px solid #e5e7eb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f9fafb}code{font:12px ui-monospace,monospace}</style></head>
<body><h1>${BRAND.displayName} 画布备份</h1>
<p>${escapeHtml(label)} · ${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据</p>
<p>fixture 记录保持离线样例标记，不能作为论文证据引用。此文件不含 API key 或 Judge 凭据。</p>
<table><thead><tr><th>节点</th><th>发现/标题</th><th>证据摘要</th><th>回答校验</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>`;
  const filename = `${BRAND.filePrefix}-canvas-${env.runtime.now().toISOString().slice(0, 10)}.html`;
  env.runtime.downloadText(filename, html, 'text/html');
  return {
    filename,
    html,
    statusMessage: `已导出 HTML：${nodes.length} 节点 / ${edges.length} 边 / ${evidence} 条证据。`,
  };
}

export async function copyCanvasShareSummary(
  input: CanvasBackupContext,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<{
  ok: boolean;
  text: string;
  statusMessage: string;
}> {
  const { nodes, edges } = input;
  const evidence = countEvidenceNodes(nodes);
  const label = resolveCanvasBackupLabel(input, '当前画布');
  const findings = nodes
    .map((node) => node.data.record?.summary)
    .filter((value): value is string => typeof value === 'string' && value !== '')
    .slice(0, 5);
  const text = [
    `${BRAND.displayName} 画布：${label}`,
    `${nodes.length} 节点 · ${edges.length} 边 · ${evidence} 条主证据`,
    ...findings.map((finding) => `- ${finding}`),
    'fixture 示例不可引用/导出为论文证据。',
  ].join('\n');
  try {
    await env.runtime.writeClipboard(text);
    return { ok: true, text, statusMessage: '分享摘要已复制。' };
  } catch {
    return { ok: false, text, statusMessage: '复制失败；请手动选择摘要。' };
  }
}

export async function copyCanvasReadOnlyLink(
  input: Pick<CanvasBackupContext, 'nodes' | 'edges'>,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<{
  ok: boolean;
  link?: string;
  statusMessage: string;
  toast: { kind: 'success' | 'error'; message: string };
}> {
  try {
    const link = buildReadOnlyLink([...input.nodes], [...input.edges]);
    await env.runtime.writeClipboard(link);
    return {
      ok: true,
      link,
      statusMessage: `只读链接已复制（${link.length} 字符）；打开后禁用编辑。`,
      toast: { kind: 'success', message: '只读链接已复制。' },
    };
  } catch (error) {
    return {
      ok: false,
      statusMessage: error instanceof Error ? error.message : String(error),
      toast: { kind: 'error', message: '只读链接生成失败。' },
    };
  }
}
