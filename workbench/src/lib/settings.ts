// Workbench-local settings. They are UI preferences, not evidence and not
// credentials; keys/Judge providers stay with the dsh host.

export const AGENT_MODEL_KEY = 'thoughtdag.workbench.agentModel';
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

export interface WorkbenchSettings {
  agentModel: string;
  agentRole: AgentRoleChoice | null;
  presentation: boolean;
  tutorialDone: boolean;
  paper: 'plain' | 'grid';
  locale: WorkbenchLocale;
}

export const DEFAULT_AGENT_MODEL = 'harness/agent';

/** Native chat only runs dsh harness models; anything else falls back. */
export function normalizeAgentModel(model: string): string {
  return model.startsWith('harness/') ? model : DEFAULT_AGENT_MODEL;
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

export function loadSettings(): WorkbenchSettings {
  return {
    agentModel: read(AGENT_MODEL_KEY) ?? DEFAULT_AGENT_MODEL,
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
