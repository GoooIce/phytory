/**
 * Browser-side HTTP client & pure canvas helpers for `/wait-what` (zero-disk, zero-new-node)
 * and `/handoff` (redacted pointer-only packet with runtime default, archive, Fresh continuation,
 * and `$TMPDIR` export).
 *
 * Strictly communicates with `/thoughtdag/api/phytory-handoff/*` (ADR-0002 isolated).
 */
import {
  PHYTORY_HANDOFF_API_BASE,
  type HandoffContextPointer,
  type HandoffPacket,
  type HandoffSuggestedSkill,
  type WaitWhatExplanationResult,
} from '../../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export interface WaitWhatRequestInput {
  workspaceId?: string | null;
  query?: string;
  contextText?: string;
  learningTrackSlug?: string | null;
}

export interface CreateHandoffInput {
  workspaceId?: string | null;
  sourceNodeId?: string | null;
  sourceSessionId?: string | null;
  title?: string;
  summary?: string;
  currentState?: string[];
  nextSteps?: string[];
  pointers?: HandoffContextPointer[];
  suggestedSkills?: Array<string | HandoffSuggestedSkill>;
}

export interface HandoffCreateResponse {
  packet: HandoffPacket;
  markdown: string;
  storageTier: 'runtime' | 'artifact' | 'tmpdir';
  relativePath: string | null;
  absolutePath: string | null;
  exportPath: string | null;
}

export interface HandoffExportResponse {
  packet: HandoffPacket;
  markdown: string;
  exportPath: string;
  redactionSummary: { totalRedacted: number; categories: string[] };
}

export interface HandoffContinueResponse {
  sessionId: string;
  packet: HandoffPacket;
  markdown: string;
  handoffPrompt: string;
  provenance: {
    edgeRole: 'provenance';
    sourceNodeId: string | null;
    sourceSessionId: string | null;
    handoffPath: string | null;
  };
}

async function requestHandoffJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_HANDOFF_API_BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string'
      ? payload.error
      : `请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return payload as T;
}

/** Zero-disk-write, zero-new-node plain Chinese glossary explanation. */
export async function requestWaitWhat(input: WaitWhatRequestInput): Promise<WaitWhatExplanationResult> {
  return requestHandoffJson<WaitWhatExplanationResult>('/wait-what', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function createHandoffPacketApi(input: CreateHandoffInput): Promise<HandoffCreateResponse> {
  return requestHandoffJson<HandoffCreateResponse>('/create', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function archiveHandoffPacketApi(
  workspaceId: string,
  relativePath: string,
): Promise<HandoffCreateResponse & { sourceRelativePath: string }> {
  return requestHandoffJson<HandoffCreateResponse & { sourceRelativePath: string }>('/archive', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, relativePath }),
  });
}

export async function exportHandoffPacketApi(input: {
  workspaceId?: string | null;
  relativePath?: string | null;
  packet?: HandoffPacket | null;
}): Promise<HandoffExportResponse> {
  return requestHandoffJson<HandoffExportResponse>('/export', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function continueHandoffInAppApi(input: {
  workspaceId?: string | null;
  relativePath?: string | null;
  packet?: HandoffPacket | null;
  sourceNodeId?: string | null;
  agentPreset?: string;
}): Promise<HandoffContinueResponse> {
  return requestHandoffJson<HandoffContinueResponse>('/continue', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function listHandoffPacketsApi(workspaceId: string): Promise<{ items: HandoffPacket[] }> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestHandoffJson<{ items: HandoffPacket[] }>(`/list?${qs}`);
}

export type DirectSlashCommandMatch =
  | { command: 'wait-what'; arg: string }
  | { command: 'handoff'; arg: string }
  | { command: 'chief-of-staff'; arg: string };

/** Recognize direct Ticket #48 slash invocations (including absorbed `/claude-handoff`). */
export function detectDirectHandoffOrWaitWhatCommand(text: string): DirectSlashCommandMatch | null {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  const match = /^\/(wait-what|handoff|claude-handoff|chief-of-staff)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  const rawCmd = match[1]!.toLowerCase();
  const arg = (match[2] ?? '').trim();
  if (rawCmd === 'wait-what') return { command: 'wait-what', arg };
  if (rawCmd === 'chief-of-staff') return { command: 'chief-of-staff', arg };
  return { command: 'handoff', arg };
}

/**
 * Pure canvas helper: construct a new Fresh top-level session Thought Node loaded with the
 * redacted Handoff Packet, connected back to the source node by a non-blocking provenance edge.
 */
export function buildFreshHandoffCanvasAddition(input: {
  sourceNode: WorkbenchNode | null;
  packet: HandoffPacket;
  markdown?: string;
  freshSessionId: string;
  handoffPrompt: string;
  newNodeId?: string;
}): { node: WorkbenchNode; provenanceEdge: WorkbenchEdge | null } {
  const { sourceNode, packet, markdown, freshSessionId, handoffPrompt } = input;
  const newNodeId = input.newNodeId?.trim() || `handoff-${crypto.randomUUID().slice(0, 10)}`;
  const nowIso = new Date().toISOString();
  const pos = sourceNode
    ? { x: Math.round(sourceNode.position.x + 504), y: Math.round(sourceNode.position.y) }
    : { x: 120, y: 120 };

  const skillsLine = packet.suggestedSkills.map(s => `/${s.skill}`).join('、');
  const node: WorkbenchNode = {
    id: newNodeId,
    position: pos,
    data: {
      kind: 'thought',
      question: `Fresh 续跑：${packet.title}`,
      response: [
        `已从脱敏交接信封（${packet.relativePath ?? packet.exportPath ?? packet.id}）拉起全新顶层会话 \`${freshSessionId}\`。`,
        '',
        packet.summary,
        '',
        `建议技能：${skillsLine}`,
      ].join('\n'),
      summary: `Fresh 续跑 · ${packet.title}`,
      topic: 'handoff',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: handoffPrompt.slice(0, 280),
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      createdAt: nowIso,
      modifiedAt: nowIso,
      highlights: [],
      highlightCount: 0,
      isRoot: true,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      dshPreset: 'standard',
      dshSessionId: freshSessionId,
      dshTurnState: 'completed',
      handoffPacket: packet,
      ...(markdown ? { handoffMarkdown: markdown } : {}),
    },
  };

  const provenanceEdge: WorkbenchEdge | null = sourceNode
    ? {
        id: `prov:${sourceNode.id}->${newNodeId}`,
        source: sourceNode.id,
        target: newNodeId,
        data: {
          edgeRole: 'provenance',
          isCrossLink: true,
          createdAt: nowIso,
        },
      }
    : null;

  return { node, provenanceEdge };
}
