// The thinking timeline: every non-frame node as a chronicle entry, sorted
// by creation time. Creation is the immutable axis; later edits are a
// secondary signal. Undated nodes stay at the head in graph order.

import type { WorkbenchNode } from './model.ts';
import { researchNodeIdentity } from './evidence/verification-reference.ts';

export const DOT_COLOR: Record<string, string> = {
  ruleout: '#a62626',
  decision: '#1f5e4b',
  pivot: '#9a5b13',
  open: '#b45309',
  insight: '#1d5d6e',
};

export interface TimelineEntry {
  id: string;
  label: string;
  identityLabel?: string;
  reading?: { owner: string; recordId: string; narration: string };
  topic?: string;
  type?: string;
  color: string;
  archived: boolean;
  recentlyEdited: boolean;
  createdAt?: string;
  modifiedAt?: string;
  kind: string;
  x: number;
  y: number;
}

export function collectTimeline(nodes: WorkbenchNode[], now = Date.now(), projectId: string | null = null): TimelineEntry[] {
  return nodes
    .filter((node) => node.data.kind !== 'frame')
    .map((node, index) => {
      const type = node.data.summaryType;
      const identity = researchNodeIdentity(node, nodes, projectId);
      const { reading, identityLabel } = identity;
      const created = node.data.createdAt === undefined ? NaN : Date.parse(node.data.createdAt);
      const modified = node.data.modifiedAt === undefined ? NaN : Date.parse(node.data.modifiedAt);
      return {
        entry: {
          id: node.id,
          label: identity.label,
          ...(identityLabel ? { identityLabel } : {}),
          ...(reading ? { reading: { owner: reading.owner, recordId: reading.recordId, narration: reading.narration } } : {}),
          ...(node.data.topic === '' ? {} : { topic: node.data.topic }),
          ...(type === undefined ? {} : { type }),
          color: (type !== undefined && DOT_COLOR[type]) || '#b8b3c7',
          archived: node.data.archived,
          recentlyEdited: Number.isFinite(created) && Number.isFinite(modified)
            && modified - created > 60_000 && now - modified < 30 * 60_000,
          ...(node.data.createdAt === undefined ? {} : { createdAt: node.data.createdAt }),
          ...(node.data.modifiedAt === undefined ? {} : { modifiedAt: node.data.modifiedAt }),
          kind: node.data.kind,
          x: node.position.x,
          y: node.position.y,
        },
        index,
      };
    })
    .sort((a, b) => {
      const left = a.entry.createdAt ?? '';
      const right = b.entry.createdAt ?? '';
      if (left < right) return -1;
      if (left > right) return 1;
      return a.index - b.index;
    })
    .map(({ entry }) => entry);
}
