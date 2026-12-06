import type { CanvasExecutionView } from './canvas-turn/index.ts';

export interface ResearchLookup {
  query: string;
  entityType: string;
  datasetVersion: string | null;
  state: 'not_found' | 'one_candidate' | 'ambiguous' | 'truncated' | 'failed';
  items: { type: string; id: string; label: string | null }[];
}

/** A read projection of native discovery, never a second resolver or an agent
 * decision. Exactly one candidate still needs the agent's scientific read. */
export function researchLookups(view: CanvasExecutionView | undefined): ResearchLookup[] {
  const execution = view?.execution;
  const observed = view?.observation;
  const turn = observed?.turn;
  if (!execution?.sessionId || !execution.requestId || !execution.userMessageId || observed?.sessionId !== execution.sessionId
    || turn?.requestId !== execution.requestId || turn.userMessageId !== execution.userMessageId
    || observed.userMessageId !== execution.userMessageId) return [];
  return turn.tools.filter(tool => tool.name === 'search_entities').flatMap(tool => {
    let args: Record<string, unknown>;
    try { args = JSON.parse(tool.call); } catch { return []; }
    if (!args || typeof args.query !== 'string' || typeof args.entity_type !== 'string') return [];
    const message = tool.resultMessage;
    const successful = typeof tool.callId === 'string' && message?.source?.kind === 'tool'
      && message.source.callId === tool.callId && message.toolCallId === tool.callId && message.isError === false;
    let result: Record<string, any> | null;
    // Read the preserved native wrapper and payload together. Legacy body-only
    // tools remain readable in the trace, but cannot establish lookup success.
    try {
      const content = message?.content;
      result = JSON.parse(Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('') : '');
    } catch { result = null; }
    const valid = successful && result && !result.error && result.ok !== false
      && typeof result.dataset_version === 'string' && typeof result.truncated === 'boolean'
      && Array.isArray(result.items) && result.items.every((item: Record<string, unknown>) => item && typeof item.id === 'string' && typeof item.type === 'string');
    const items = valid ? result!.items.map((item: Record<string, unknown>) => ({ id: item.id as string, type: item.type as string,
      label: typeof item.label === 'string' ? item.label : null })) : [];
    return [{ query: args.query, entityType: args.entity_type, datasetVersion: valid ? result!.dataset_version : null,
      state: !valid ? 'failed' : result!.truncated ? 'truncated' : items.length === 0 ? 'not_found' : items.length === 1 ? 'one_candidate' : 'ambiguous', items }];
  });
}
