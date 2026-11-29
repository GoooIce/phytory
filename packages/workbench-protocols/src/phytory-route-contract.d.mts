import type { SkillRole } from './phytory-skills-catalog.mjs';

export declare const PHYTORY_ROUTE_SCHEMA_VERSION: 'phytory-route/1';
export declare const PHYTORY_ROUTE_TOOL_NAME: 'emit_phytory_route';

export type RouteActionKind = 'work-item' | 'research-thought' | 'methodology-thought';
export type RouteWorkItemKind = 'triage' | 'effort' | 'decision' | 'spec' | 'slice' | 'diagnostic';
export type RoutePointerKind = 'node' | 'work-item' | 'file' | 'wiki';

export interface PhytoryRouteContextPointer {
  label: string;
  ref: string;
  kind: RoutePointerKind;
}

export interface PhytoryRouteEntry {
  skill: string;
  label: string;
  role: SkillRole;
  actionKind: RouteActionKind;
  workItemKind?: RouteWorkItemKind;
  workItemId?: string;
  suggestedTitle?: string;
  prefillPrompt: string;
  contextPointers: PhytoryRouteContextPointer[];
  rationale: string;
}

export interface PhytoryRouteDisambiguation {
  comparedSkills: [string, string];
  note: string;
}

export interface PhytoryRouteCardPayload {
  schema_version: 'phytory-route/1';
  summary: string;
  entries: PhytoryRouteEntry[];
  disambiguation?: PhytoryRouteDisambiguation;
}

export declare const ROUTE_ACTION_KINDS: readonly RouteActionKind[];
export declare const ROUTE_WORK_ITEM_KINDS: readonly RouteWorkItemKind[];
export declare const ROUTE_POINTER_KINDS: readonly RoutePointerKind[];

export declare function validatePhytoryRoutePayload(raw: unknown): PhytoryRouteCardPayload;

export declare function extractPhytoryRouteCardsFromToolCalls(
  tools: ReadonlyArray<{ name?: string; result?: unknown }> | null | undefined,
): PhytoryRouteCardPayload[];
