/**
 * Structured output contract for the `/ask-phytory` pure router (`phytory-route/1`).
 *
 * Replaces legacy regex text extraction with a strictly validated
 * tool payload (`emit_phytory_route`):
 *   - 1 to 3 direct action entries with context pointers
 *   - At most 1 on-demand disambiguation note
 *   - Zero retired legacy skill aliases
 */
import {
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  SKILL_ROLES,
  getPhytorySkillMetadata,
} from './phytory-skills-catalog.mjs';

export const PHYTORY_ROUTE_SCHEMA_VERSION = 'phytory-route/1';
export const PHYTORY_ROUTE_TOOL_NAME = 'emit_phytory_route';

export const ROUTE_ACTION_KINDS = Object.freeze([
  'work-item',
  'research-thought',
  'methodology-thought',
]);

export const ROUTE_WORK_ITEM_KINDS = Object.freeze([
  'triage',
  'effort',
  'decision',
  'spec',
  'slice',
  'diagnostic',
]);

export const ROUTE_POINTER_KINDS = Object.freeze([
  'node',
  'work-item',
  'file',
  'wiki',
]);

const VALID_SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireNonEmptyText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} 必须是非空字符串`);
  }
  return value.trim();
}

function optionalText(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new Error(`${field} 必须是字符串`);
  }
  return value.trim();
}

function normalizeSkillName(raw, field) {
  const cleaned = requireNonEmptyText(raw, field).replace(/^\/+/, '').toLowerCase();
  if (!VALID_SKILL_NAME_RE.test(cleaned)) {
    throw new Error(`${field} 技能名称不合法：${raw}`);
  }
  if (cleaned.startsWith('ask-') && cleaned !== 'ask-phytory') {
    throw new Error(`${field} 包含已停用的路由入口：${raw}`);
  }
  if (EXCLUDED_UPSTREAM_MISC_SKILLS.includes(cleaned)) {
    throw new Error(`${field} 包含已冻结排除的技能：${raw}`);
  }
  return cleaned;
}

export function validatePhytoryRoutePayload(raw) {
  if (!isRecord(raw)) {
    throw new Error('路由动作卡载荷必须是对象');
  }
  if (raw.schema_version !== PHYTORY_ROUTE_SCHEMA_VERSION) {
    throw new Error(`schema_version 必须是 "${PHYTORY_ROUTE_SCHEMA_VERSION}"`);
  }
  const summary = requireNonEmptyText(raw.summary, 'summary');

  if (!Array.isArray(raw.entries) || raw.entries.length < 1 || raw.entries.length > 3) {
    throw new Error('entries 必须包含 1 到 3 个直达入口');
  }

  const entries = raw.entries.map((item, idx) => {
    const prefix = `entries[${idx}]`;
    if (!isRecord(item)) {
      throw new Error(`${prefix} 必须是对象`);
    }
    const skill = normalizeSkillName(item.skill, `${prefix}.skill`);
    const meta = getPhytorySkillMetadata(skill);
    const label = requireNonEmptyText(item.label, `${prefix}.label`);
    const role = typeof item.role === 'string' && SKILL_ROLES.includes(item.role)
      ? item.role
      : meta?.role;
    if (!role || !SKILL_ROLES.includes(role)) {
      throw new Error(`${prefix}.role 必须是 methodology 或 research-action`);
    }

    const actionKind = typeof item.actionKind === 'string' && ROUTE_ACTION_KINDS.includes(item.actionKind)
      ? item.actionKind
      : (role === 'research-action'
        ? 'research-thought'
        : meta?.workItemTargetKind
          ? 'work-item'
          : 'methodology-thought');

    let workItemKind;
    if (actionKind === 'work-item') {
      const candidateKind = item.workItemKind;
      if (typeof candidateKind !== 'string' || !ROUTE_WORK_ITEM_KINDS.includes(candidateKind)) {
        throw new Error(`${prefix}.workItemKind 缺失或无效（需为 ${ROUTE_WORK_ITEM_KINDS.join(' / ')}）`);
      }
      workItemKind = candidateKind;
    } else if (item.workItemKind !== undefined && item.workItemKind !== null) {
      if (typeof item.workItemKind !== 'string' || !ROUTE_WORK_ITEM_KINDS.includes(item.workItemKind)) {
        throw new Error(`${prefix}.workItemKind 无效`);
      }
      workItemKind = item.workItemKind;
    }

    const workItemId = optionalText(item.workItemId, `${prefix}.workItemId`);
    const suggestedTitle = optionalText(item.suggestedTitle, `${prefix}.suggestedTitle`);
    const prefillPrompt = requireNonEmptyText(item.prefillPrompt, `${prefix}.prefillPrompt`);
    const rationale = requireNonEmptyText(item.rationale, `${prefix}.rationale`);

    const rawPointers = item.contextPointers === undefined ? [] : item.contextPointers;
    if (!Array.isArray(rawPointers)) {
      throw new Error(`${prefix}.contextPointers 必须是数组`);
    }
    const contextPointers = rawPointers.map((ptr, pIdx) => {
      if (!isRecord(ptr)) {
        throw new Error(`${prefix}.contextPointers[${pIdx}] 必须是对象`);
      }
      const pLabel = requireNonEmptyText(ptr.label, `${prefix}.contextPointers[${pIdx}].label`);
      const pRef = requireNonEmptyText(ptr.ref, `${prefix}.contextPointers[${pIdx}].ref`);
      const pKind = typeof ptr.kind === 'string' && ROUTE_POINTER_KINDS.includes(ptr.kind)
        ? ptr.kind
        : 'node';
      return { label: pLabel, ref: pRef, kind: pKind };
    });

    return {
      skill,
      label,
      role,
      actionKind,
      ...(workItemKind ? { workItemKind } : {}),
      ...(workItemId ? { workItemId } : {}),
      ...(suggestedTitle ? { suggestedTitle } : {}),
      prefillPrompt,
      contextPointers,
      rationale,
    };
  });

  let disambiguation = null;
  if (raw.disambiguation !== undefined && raw.disambiguation !== null) {
    if (!isRecord(raw.disambiguation)) {
      throw new Error('disambiguation 必须是单个对象或 null（最多 1 条易混淆辨析）');
    }
    const compared = raw.disambiguation.comparedSkills;
    if (!Array.isArray(compared) || compared.length !== 2) {
      throw new Error('disambiguation.comparedSkills 必须包含恰好 2 个技能名称');
    }
    const first = normalizeSkillName(compared[0], 'disambiguation.comparedSkills[0]');
    const second = normalizeSkillName(compared[1], 'disambiguation.comparedSkills[1]');
    const note = requireNonEmptyText(raw.disambiguation.note, 'disambiguation.note');
    disambiguation = {
      comparedSkills: [first, second],
      note,
    };
  }

  return {
    schema_version: PHYTORY_ROUTE_SCHEMA_VERSION,
    summary,
    entries,
    ...(disambiguation ? { disambiguation } : {}),
  };
}

/**
 * Extract strictly validated `phytory-route/1` cards from structured tool calls.
 * Fail-closed: malformed or non-matching tool outputs are ignored.
 */
export function extractPhytoryRouteCardsFromToolCalls(tools) {
  const out = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!tool || tool.name !== PHYTORY_ROUTE_TOOL_NAME) continue;
    let parsed = tool.result;
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        continue;
      }
    }
    try {
      out.push(validatePhytoryRoutePayload(parsed));
    } catch {
      // Fail-closed on malformed payloads
    }
  }
  return out;
}
