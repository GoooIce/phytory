import {
  PHYTORY_SKILLS_CATALOG,
  assertSkillInvocationAllowed,
  buildEffectiveSkillsCatalog,
  getPhytorySkillMetadata,
  guardSkillInvocation,
  type PhytorySkillMetadata,
} from '../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import type { DshSkillOption } from './host-bridge.ts';
import { getDomainSlashSkills } from './domain-extensions.ts';
import type { WorkbenchLocale } from './settings.ts';

export {
  PHYTORY_SKILLS_CATALOG,
  assertSkillInvocationAllowed,
  buildEffectiveSkillsCatalog,
  getPhytorySkillMetadata,
  guardSkillInvocation,
};

export interface SlashQueryMatch {
  start: number;
  end: number;
  query: string;
}

export interface SlashSkillGroup {
  id: 'methodology' | 'research-action' | 'project' | 'global';
  label: string;
  items: DshSkillOption[];
  defaultExpanded: boolean;
}

export interface GroupedSlashSkills {
  methodologyGroup: SlashSkillGroup;
  researchActionGroup: SlashSkillGroup;
  /** Compatibility union of methodology + research-action Phytory skills. */
  projectGroup: SlashSkillGroup;
  globalGroup: SlashSkillGroup;
  totalCount: number;
}

export interface GroupSlashSkillsOptions {
  workspaceSignals?: readonly string[];
  /** Include full catalog entries even before individual `.dsh/skills/<name>/SKILL.md` files exist on disk. */
  includeCatalogDefaults?: boolean;
  /** Active execution preset ID used to isolate domain-mode skills from builtin presets. */
  agentPreset?: string | null;
  /** UI locale for group headers (`zh` default, `en` English). */
  locale?: WorkbenchLocale;
}

/** Ordered base workflow command list derived strictly from the metadata catalog (no hardcoded 6-skill list). */
export const PROJECT_SKILL_WORKFLOW_ORDER: readonly string[] = Object.freeze(
  PHYTORY_SKILLS_CATALOG
    .filter((skill) => skill.hiddenFromMenu !== true)
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((skill) => skill.name),
);

const SLASH_TRIGGER_RE = /(?:^|\s)\/([a-z0-9-]*)$/i;
const USER_HOME_DSH_PATH_RE = /^\/(?:Users|home)\/[^/]+\/\.dsh\/skills\//;

/** Reject retired commands before a draft creates a session or reaches the host. */
export function slashSkillInvocationError(draftText: string): string | null {
  const command = /^\/([a-z0-9-]+)(?:\s|$)/i.exec(draftText.trim())?.[1];
  if (!command) return null;
  const result = assertSkillInvocationAllowed({ targetSkill: command, invokedBy: 'user' });
  return result.allowed ? null : result.message ?? '此技能已停用。';
}

/** Detect a `/` slash skill trigger at input start, line start, or after whitespace. */
export function detectSlashQuery(text: string, cursorPos: number): SlashQueryMatch | null {
  const clampedEnd = Math.max(0, Math.min(cursorPos, text.length));
  const prefix = text.slice(0, clampedEnd);
  const match = SLASH_TRIGGER_RE.exec(prefix);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = clampedEnd - query.length - 1;
  if (start < 0 || text[start] !== '/') return null;
  return { start, end: clampedEnd, query };
}

/**
 * Returns true when the entire trimmed draft text is already an exact bare
 * slash command matching the active skill (e.g. `/lit-review` with no trailing
 * space), so pressing Enter outside IME closes the menu and submits directly
 * without requiring a second Enter.
 */
export function shouldSubmitExactSlashOnEnter(input: {
  draftText: string;
  slashMatch: SlashQueryMatch | null;
  activeSkillName?: string | null;
}): boolean {
  const { draftText, slashMatch, activeSkillName } = input;
  if (!slashMatch || !activeSkillName) return false;
  if (slashMatch.start !== 0 || slashMatch.end !== draftText.length) return false;
  if (draftText.trim() !== draftText) return false;
  const query = slashMatch.query.trim().toLowerCase();
  const target = activeSkillName.trim().replace(/^\/+/, '').toLowerCase();
  return query.length > 0 && query === target;
}

/** Replace the matched `/query` span with `/<skillName> ` and return the next text & cursor. */
export function applySlashSkillSelection(
  text: string,
  match: { start: number; end: number },
  skillName: string,
): { nextText: string; nextCursor: number } {
  const cleanName = skillName.trim().replace(/^\/+/, '');
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  const hasTrailingSpace = after.startsWith(' ');
  const inserted = `/${cleanName}${hasTrailingSpace ? '' : ' '}`;
  const nextText = `${before}${inserted}${after}`;
  const nextCursor = before.length + cleanName.length + 2;
  return { nextText, nextCursor };
}

function isProjectDshSkill(skill: DshSkillOption, catalogByName: Map<string, PhytorySkillMetadata>): boolean {
  if (catalogByName.has(skill.name)) return true;
  if (skill.role === 'methodology' || skill.role === 'research-action') return true;
  if (skill.source === 'project-dsh') return true;
  if (skill.domainPackId || skill.source === 'domain-pack' || skill.source?.startsWith('domain-pack:')) return true;
  if (typeof skill.source === 'string' && skill.source !== '' && skill.source !== 'unknown') {
    return false;
  }
  if (typeof skill.path === 'string' && skill.path !== '') {
    const normalized = skill.path.replaceAll('\\', '/');
    if (USER_HOME_DSH_PATH_RE.test(normalized)) return false;
    return normalized.includes('/.dsh/skills/');
  }
  return false;
}

function matchesSearchNeedle(skill: DshSkillOption, meta: PhytorySkillMetadata | undefined, needle: string): boolean {
  if (!needle) return true;
  if (skill.name.toLowerCase().includes(needle)) return true;
  if ((skill.description ?? '').toLowerCase().includes(needle)) return true;
  if ((skill.titleZh ?? meta?.titleZh ?? '').toLowerCase().includes(needle)) return true;
  if ((skill.groupLabel ?? meta?.groupLabel ?? '').toLowerCase().includes(needle)) return true;
  if ((skill.routeSummary ?? meta?.routeSummary ?? '').toLowerCase().includes(needle)) return true;
  if (meta?.keywords?.some((kw) => kw.toLowerCase().includes(needle))) return true;
  return false;
}

function enrichSkillWithMetadata(skill: DshSkillOption, meta: PhytorySkillMetadata | undefined): DshSkillOption {
  if (!meta) {
    return {
      ...skill,
      invocationPolicy: skill.invocationPolicy ?? (skill.modelInvocable === false ? 'user-only' : 'composable'),
    };
  }
  const isDynamic = (skill.skillMounting ?? meta.skillMounting) === 'dynamic';
  const datasetReady = skill.datasetReady ?? meta.datasetReady;
  const disabled = skill.disabled ?? meta.disabled ?? (datasetReady === false ? true : undefined);
  const missingDatasetSlots = skill.missingDatasetSlots ?? meta.missingDatasetSlots;
  const guidanceRoute = skill.guidanceRoute ?? meta.guidanceRoute;
  return {
    ...skill,
    description: skill.description?.trim() ? skill.description : meta.description,
    role: skill.role ?? meta.role,
    invocationPolicy: skill.invocationPolicy ?? meta.invocationPolicy,
    modelInvocable: isDynamic || datasetReady === false
      ? false
      : (typeof skill.modelInvocable === 'boolean' ? skill.modelInvocable : meta.invocationPolicy === 'composable'),
    category: skill.category ?? meta.category,
    titleZh: skill.titleZh ?? meta.titleZh,
    workItemTargetKind: skill.workItemTargetKind ?? meta.workItemTargetKind ?? null,
    ...(meta.domainPackId && !skill.domainPackId ? { domainPackId: meta.domainPackId } : {}),
    ...(meta.presetId && !skill.presetId ? { presetId: meta.presetId } : {}),
    ...(meta.skillMounting && !skill.skillMounting ? { skillMounting: meta.skillMounting } : {}),
    ...(meta.group && !skill.group ? { group: meta.group } : {}),
    ...(meta.groupLabel && !skill.groupLabel ? { groupLabel: meta.groupLabel } : {}),
    ...(meta.routeSummary && !skill.routeSummary ? { routeSummary: meta.routeSummary } : {}),
    ...(meta.requiresWorkspaceSignals && !skill.requiresWorkspaceSignals ? { requiresWorkspaceSignals: meta.requiresWorkspaceSignals } : {}),
    ...(meta.requiredDatasetSlots && !skill.requiredDatasetSlots ? { requiredDatasetSlots: meta.requiredDatasetSlots } : {}),
    ...(typeof datasetReady === 'boolean' ? { datasetReady } : {}),
    ...(typeof disabled === 'boolean' ? { disabled } : {}),
    ...(missingDatasetSlots?.length ? { missingDatasetSlots } : {}),
    ...(guidanceRoute ? { guidanceRoute } : {}),
  };
}

/**
 * Group skills dynamically from the metadata catalog into:
 *   1. 方法论编排技能 (`methodologyGroup`)
 *   2. 科研专项技能 (`researchActionGroup`, including domain pack extensions)
 *   3. 更多工作区/全局技能 (`globalGroup`, collapsible)
 *
 * Filters out skills whose `requiresWorkspaceSignals` are not satisfied in the current workspace.
 */
export function groupAndFilterSlashSkills(
  skills: readonly DshSkillOption[],
  query: string,
  options: GroupSlashSkillsOptions = {},
): GroupedSlashSkills {
  const needle = query.trim().toLowerCase();
  const workspaceSignals = options.workspaceSignals ?? [];
  const signalSet = new Set(workspaceSignals.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const activePreset = typeof options.agentPreset === 'string' && options.agentPreset.trim()
    ? options.agentPreset.trim()
    : null;

  const domainSkills = getDomainSlashSkills()
    .filter((s) => {
      if (!s.presetId) return true;
      if (!activePreset) return false;
      return s.presetId === activePreset;
    })
    .map((s) => ({
      name: s.name,
      role: s.role ?? ('research-action' as const),
      invocationPolicy: s.invocationPolicy ?? ('user-only' as const),
      description: s.description,
      titleZh: s.titleZh,
      requiresWorkspaceSignals: s.requiresWorkspaceSignals,
      requiredDatasetSlots: s.requiredDatasetSlots,
      domainPackId: s.domainPackId,
      presetId: s.presetId,
      skillMounting: s.skillMounting,
      group: s.group,
      groupLabel: s.groupLabel,
      routeSummary: s.routeSummary,
      insertAfter: s.insertAfter,
    }));

  const effectiveCatalog = buildEffectiveSkillsCatalog({
    workspaceSignals,
    domainSkills,
    includeHidden: false,
  });
  const catalogByName = new Map(effectiveCatalog.map((entry) => [entry.name, entry]));
  const orderMap = new Map(effectiveCatalog.map((entry, idx) => [entry.name, entry.order ?? idx]));

  // Start with discovered host skills, deduplicated and enriched with metadata
  const seen = new Map<string, DshSkillOption>();
  for (const raw of skills) {
    if (!raw || typeof raw.name !== 'string') continue;
    const name = raw.name.trim();
    if (!name || (name.startsWith('ask-') && name !== 'ask-phytory')) continue;

    // Respect workspace visibility & hiddenFromMenu on known base catalog items
    const baseMeta = getPhytorySkillMetadata(name);
    const visibleMeta = catalogByName.get(name);
    if (baseMeta && !visibleMeta) continue;

    // Respect domain-mode preset isolation on discovered entries too
    if (raw.presetId && activePreset && raw.presetId !== activePreset) continue;

    // Respect workspace signals declared directly on custom/domain skills
    const reqSignals = raw.requiresWorkspaceSignals ?? visibleMeta?.requiresWorkspaceSignals ?? [];
    if (reqSignals.some((sig) => !signalSet.has(sig.trim().toLowerCase()))) continue;

    const enriched = enrichSkillWithMetadata({ ...raw, name }, visibleMeta);
    const existing = seen.get(name);
    if (!existing || (!isProjectDshSkill(existing, catalogByName) && isProjectDshSkill(enriched, catalogByName))) {
      seen.set(name, enriched);
    }
  }

  // Optionally merge full metadata catalog entries (used by ResearchCanvasDraftInput so all
  // 24 methodology + 5 research-action + domain skills are always discoverable by metadata)
  if (options.includeCatalogDefaults === true) {
    for (const entry of effectiveCatalog) {
      if (seen.has(entry.name)) continue;
      seen.set(entry.name, {
        name: entry.name,
        description: entry.description,
        source: entry.domainPackId ? `domain-pack:${entry.domainPackId}` : 'project-dsh',
        modelInvocable: entry.skillMounting === 'dynamic' || entry.datasetReady === false
          ? false
          : entry.invocationPolicy === 'composable',
        role: entry.role,
        invocationPolicy: entry.invocationPolicy,
        category: entry.category,
        titleZh: entry.titleZh,
        workItemTargetKind: entry.workItemTargetKind ?? null,
        ...(entry.domainPackId ? { domainPackId: entry.domainPackId } : {}),
        ...(entry.presetId ? { presetId: entry.presetId } : {}),
        ...(entry.skillMounting ? { skillMounting: entry.skillMounting } : {}),
        ...(entry.group ? { group: entry.group } : {}),
        ...(entry.groupLabel ? { groupLabel: entry.groupLabel } : {}),
        ...(entry.routeSummary ? { routeSummary: entry.routeSummary } : {}),
        ...(entry.requiresWorkspaceSignals ? { requiresWorkspaceSignals: entry.requiresWorkspaceSignals } : {}),
        ...(entry.requiredDatasetSlots ? { requiredDatasetSlots: entry.requiredDatasetSlots } : {}),
        ...(typeof entry.datasetReady === 'boolean' ? { datasetReady: entry.datasetReady } : {}),
        ...(typeof entry.disabled === 'boolean' ? { disabled: entry.disabled } : {}),
        ...(entry.missingDatasetSlots?.length ? { missingDatasetSlots: entry.missingDatasetSlots } : {}),
        ...(entry.guidanceRoute ? { guidanceRoute: entry.guidanceRoute } : {}),
      });
    }
  }

  const methodologyItems: DshSkillOption[] = [];
  const researchActionItems: DshSkillOption[] = [];
  const globalItems: DshSkillOption[] = [];

  for (const skill of seen.values()) {
    const meta = catalogByName.get(skill.name);
    if (!matchesSearchNeedle(skill, meta, needle)) continue;
    if (isProjectDshSkill(skill, catalogByName)) {
      if (skill.role === 'methodology' || meta?.role === 'methodology') {
        methodologyItems.push(skill);
      } else {
        researchActionItems.push(skill);
      }
    } else {
      globalItems.push(skill);
    }
  }

  const compareByOrder = (a: DshSkillOption, b: DshSkillOption) => {
    const orderA = orderMap.get(a.name);
    const orderB = orderMap.get(b.name);
    if (orderA !== undefined && orderB !== undefined && orderA !== orderB) return orderA - orderB;
    if (orderA !== undefined) return -1;
    if (orderB !== undefined) return 1;
    return a.name.localeCompare(b.name);
  };

  methodologyItems.sort(compareByOrder);
  researchActionItems.sort(compareByOrder);
  globalItems.sort((a, b) => a.name.localeCompare(b.name));

  const projectItems = [...methodologyItems, ...researchActionItems];
  const isEn = options.locale === 'en';

  return {
    methodologyGroup: {
      id: 'methodology',
      label: isEn ? 'Methodology skills' : '方法论编排技能',
      items: methodologyItems,
      defaultExpanded: true,
    },
    researchActionGroup: {
      id: 'research-action',
      label: isEn ? 'Research skills' : '科研专项技能',
      items: researchActionItems,
      defaultExpanded: true,
    },
    projectGroup: {
      id: 'project',
      label: isEn ? 'Phytory skills' : '禾络技能',
      items: projectItems,
      defaultExpanded: true,
    },
    globalGroup: {
      id: 'global',
      label: isEn ? 'More workspace & global skills' : '更多工作区/全局技能',
      items: globalItems,
      defaultExpanded: needle.length > 0,
    },
    totalCount: projectItems.length + globalItems.length,
  };
}
