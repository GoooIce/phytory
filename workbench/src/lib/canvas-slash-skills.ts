import type { DshSkillOption } from './host-bridge.ts';
import { getDomainSlashSkills } from './domain-extensions.ts';

export interface SlashQueryMatch {
  start: number;
  end: number;
  query: string;
}

export interface SlashSkillGroup {
  id: 'project' | 'global';
  label: string;
  items: DshSkillOption[];
  defaultExpanded: boolean;
}

export interface GroupedSlashSkills {
  projectGroup: SlashSkillGroup;
  globalGroup: SlashSkillGroup;
  totalCount: number;
}

export const PROJECT_SKILL_WORKFLOW_ORDER: readonly string[] = [
  'ask-hl',
  'lit-review',
  'flint-charts',
  'paper-plot',
  'paper-draft',
  'paper-review',
];

function getEffectiveWorkflowOrder(): string[] {
  const order = [...PROJECT_SKILL_WORKFLOW_ORDER];
  for (const skill of getDomainSlashSkills()) {
    if (order.includes(skill.name)) continue;
    if (skill.insertAfter) {
      const idx = order.indexOf(skill.insertAfter);
      if (idx >= 0) {
        order.splice(idx + 1, 0, skill.name);
        continue;
      }
    }
    order.push(skill.name);
  }
  return order;
}

function getKnownProjectSkillNames(): Set<string> {
  return new Set<string>([
    ...PROJECT_SKILL_WORKFLOW_ORDER,
    ...getDomainSlashSkills().map((skill) => skill.name),
  ]);
}

const SLASH_TRIGGER_RE = /(?:^|\s)\/([a-z0-9-]*)$/i;
const USER_HOME_DSH_PATH_RE = /^\/(?:Users|home)\/[^/]+\/\.dsh\/skills\//;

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
 * slash command matching the active skill (e.g. `/ask-hl` with no trailing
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

function isProjectDshSkill(skill: DshSkillOption): boolean {
  if (skill.source === 'project-dsh') return true;
  if (typeof skill.source === 'string' && skill.source !== '' && skill.source !== 'unknown') {
    return false;
  }
  if (typeof skill.path === 'string' && skill.path !== '') {
    const normalized = skill.path.replaceAll('\\', '/');
    if (USER_HOME_DSH_PATH_RE.test(normalized)) return false;
    return normalized.includes('/.dsh/skills/');
  }
  return getKnownProjectSkillNames().has(skill.name);
}

function compareProjectSkills(a: DshSkillOption, b: DshSkillOption, rankMap: Map<string, number>): number {
  const rankA = rankMap.get(a.name);
  const rankB = rankMap.get(b.name);
  if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
  if (rankA !== undefined) return -1;
  if (rankB !== undefined) return 1;
  return a.name.localeCompare(b.name);
}

/** Group skills into top 「禾络科研技能」 and collapsible 「更多工作区/全局技能」, filtering across both. */
export function groupAndFilterSlashSkills(
  skills: readonly DshSkillOption[],
  query: string,
): GroupedSlashSkills {
  const needle = query.trim().toLowerCase();
  const seen = new Map<string, DshSkillOption>();
  for (const raw of skills) {
    if (!raw || typeof raw.name !== 'string') continue;
    const name = raw.name.trim();
    if (!name) continue;
    const existing = seen.get(name);
    if (!existing || (!isProjectDshSkill(existing) && isProjectDshSkill(raw))) {
      seen.set(name, { ...raw, name });
    }
  }

  const projectItems: DshSkillOption[] = [];
  const globalItems: DshSkillOption[] = [];

  for (const skill of seen.values()) {
    if (needle !== '') {
      const hayName = skill.name.toLowerCase();
      const hayDesc = (skill.description ?? '').toLowerCase();
      if (!hayName.includes(needle) && !hayDesc.includes(needle)) continue;
    }
    if (isProjectDshSkill(skill)) {
      projectItems.push(skill);
    } else {
      globalItems.push(skill);
    }
  }

  const rankMap = new Map<string, number>(
    getEffectiveWorkflowOrder().map((name, index) => [name, index]),
  );
  projectItems.sort((a, b) => compareProjectSkills(a, b, rankMap));
  globalItems.sort((a, b) => a.name.localeCompare(b.name));

  return {
    projectGroup: {
      id: 'project',
      label: '禾络科研技能',
      items: projectItems,
      defaultExpanded: true,
    },
    globalGroup: {
      id: 'global',
      label: '更多工作区/全局技能',
      items: globalItems,
      defaultExpanded: needle.length > 0,
    },
    totalCount: projectItems.length + globalItems.length,
  };
}
