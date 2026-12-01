// Workbench-local settings. They are UI preferences, not evidence and not
// credentials; keys/Judge providers stay with the dsh host.

export const AGENT_MODEL_KEY = 'thoughtdag.workbench.agentModel';
export const AGENT_PRESET_KEY = 'thoughtdag.workbench.agentPreset';
export const AGENT_REASONING_EFFORT_KEY = 'thoughtdag.workbench.agentReasoningEffort';
export const EXECUTION_BUDGET_KEY = 'thoughtdag.workbench.executionBudget';
export const AGENT_ROLE_KEY = 'thoughtdag.workbench.agentRole';
export const PRESENTATION_KEY = 'thoughtdag.workbench.presentation';
export const TUTORIAL_KEY = 'thoughtdag.workbench.tutorialDone';
export const PAPER_KEY = 'thoughtdag.workbench.paper';
export const LOCALE_KEY = 'thoughtdag.workbench.locale';

export type WorkbenchLocale = 'zh' | 'en';

export interface AgentRoleChoice {
  id: string;
  name: string;
  prompt: string;
}

export interface ExecutionBudget {
  maxCalls: number;
  deadlineMs: number;
}

export interface WorkbenchSettings {
  agentModel: string;
  agentPreset: string;
  agentReasoningEffort: string;
  executionBudget: ExecutionBudget;
  agentRole: AgentRoleChoice | null;
  presentation: boolean;
  tutorialDone: boolean;
  paper: 'plain' | 'grid';
  locale: WorkbenchLocale;
}

export const DEFAULT_AGENT_MODEL = 'harness/agent';
export const DEFAULT_AGENT_PRESET = 'standard';
export const DEFAULT_AGENT_REASONING_EFFORT = '';
export const DEFAULT_EXECUTION_BUDGET: ExecutionBudget = { maxCalls: 8, deadlineMs: 120_000 };

/** Native chat only runs dsh harness models; anything else falls back. */
export function normalizeAgentModel(model: string): string {
  const trimmed = typeof model === 'string' ? model.trim() : '';
  if (!trimmed) return DEFAULT_AGENT_MODEL;
  if (trimmed.startsWith('harness/')) return trimmed;
  const sep = trimmed.indexOf('::');
  if (sep > 0) {
    const provider = trimmed.slice(0, sep).trim();
    const modelName = trimmed.slice(sep + 2).trim();
    if (provider && modelName) {
      return `harness/agent/${provider}/${modelName}`;
    }
  }
  return DEFAULT_AGENT_MODEL;
}

function read(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

export function loadAgentRole(): AgentRoleChoice | null {
  const raw = read(AGENT_ROLE_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AgentRoleChoice>;
    if (typeof parsed?.id !== 'string' || typeof parsed?.name !== 'string' || typeof parsed?.prompt !== 'string') return null;
    return { id: parsed.id, name: parsed.name, prompt: parsed.prompt };
  } catch {
    return null;
  }
}

export function loadExecutionBudget(): ExecutionBudget {
  const raw = read(EXECUTION_BUDGET_KEY);
  if (raw === null) return { ...DEFAULT_EXECUTION_BUDGET };
  try {
    const parsed = JSON.parse(raw) as Partial<ExecutionBudget>;
    const maxCalls = typeof parsed?.maxCalls === 'number' && Number.isFinite(parsed.maxCalls) && parsed.maxCalls > 0 ? parsed.maxCalls : DEFAULT_EXECUTION_BUDGET.maxCalls;
    const deadlineMs = typeof parsed?.deadlineMs === 'number' && Number.isFinite(parsed.deadlineMs) && parsed.deadlineMs > 0 ? parsed.deadlineMs : DEFAULT_EXECUTION_BUDGET.deadlineMs;
    return { maxCalls, deadlineMs };
  } catch {
    return { ...DEFAULT_EXECUTION_BUDGET };
  }
}

export function loadSettings(): WorkbenchSettings {
  return {
    agentModel: read(AGENT_MODEL_KEY) ?? DEFAULT_AGENT_MODEL,
    agentPreset: read(AGENT_PRESET_KEY) ?? DEFAULT_AGENT_PRESET,
    agentReasoningEffort: read(AGENT_REASONING_EFFORT_KEY)?.trim() ?? DEFAULT_AGENT_REASONING_EFFORT,
    executionBudget: loadExecutionBudget(),
    agentRole: loadAgentRole(),
    presentation: read(PRESENTATION_KEY) === 'on',
    tutorialDone: read(TUTORIAL_KEY) === '1',
    paper: read(PAPER_KEY) === 'grid' ? 'grid' : 'plain',
    locale: read(LOCALE_KEY) === 'en' ? 'en' : 'zh',
  };
}

export function saveAgentModel(model: string): void {
  write(AGENT_MODEL_KEY, model);
}

export function saveAgentPreset(preset: string): void {
  write(AGENT_PRESET_KEY, preset);
}

export function saveAgentReasoningEffort(effort: string): void {
  const normalized = effort.trim();
  if (normalized === '') {
    try { window.localStorage.removeItem(AGENT_REASONING_EFFORT_KEY); } catch { /* ignore */ }
  } else {
    write(AGENT_REASONING_EFFORT_KEY, normalized);
  }
}

export function saveExecutionBudget(budget: ExecutionBudget): void {
  write(EXECUTION_BUDGET_KEY, JSON.stringify(budget));
}

export function saveAgentRole(role: AgentRoleChoice | null): void {
  if (role === null) {
    try { window.localStorage.removeItem(AGENT_ROLE_KEY); } catch { /* ignore */ }
  } else {
    write(AGENT_ROLE_KEY, JSON.stringify(role));
  }
}

export function savePresentation(on: boolean): void {
  write(PRESENTATION_KEY, on ? 'on' : 'off');
}

export function saveTutorialDone(done: boolean): void {
  write(TUTORIAL_KEY, done ? '1' : '0');
}

export function savePaper(paper: 'plain' | 'grid'): void {
  write(PAPER_KEY, paper);
}

export function saveLocale(locale: WorkbenchLocale): void {
  write(LOCALE_KEY, locale);
}
