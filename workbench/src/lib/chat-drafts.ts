interface ChatTextState {
  chatDrafts: Record<string, string>;
  chatPrompts: Record<string, string>;
}

export function chatDraftKey(projectId: string | null, sessionId: string | null): string {
  return JSON.stringify([projectId, sessionId]);
}

/** A new auxiliary action never silently replaces text awaiting review. */
export function queueChatHandoff(prompts: Record<string, string>, key: string, text: string | null): Record<string, string> {
  const next = { ...prompts };
  if (text === null || text === '') delete next[key];
  else next[key] = next[key] ? `${next[key]}\n\n${text}` : text;
  return next;
}

/** Only the first explicit session choice assigns this canvas's unassigned text. */
export function assignUnassignedChatDraft(state: ChatTextState, projectId: string | null, sessionId: string): ChatTextState {
  const source = chatDraftKey(projectId, null), target = chatDraftKey(projectId, sessionId);
  const draft = state.chatDrafts[source], pending = state.chatPrompts[source];
  if (!draft && !pending) return state;
  const chatDrafts = { ...state.chatDrafts };
  let chatPrompts = { ...state.chatPrompts };
  if (draft) {
    if (chatDrafts[target]) chatPrompts = queueChatHandoff(chatPrompts, target, draft);
    else chatDrafts[target] = draft;
  }
  if (pending) chatPrompts = queueChatHandoff(chatPrompts, target, pending);
  delete chatDrafts[source];
  delete chatPrompts[source];
  return { chatDrafts, chatPrompts };
}

/** Auto-fills an empty draft from a queued prompt without touching occupied drafts. */
export function takeQueuedChatPromptForEmptyDraft(
  chatDrafts: Record<string, string>,
  chatPrompt: string | null,
  key: string,
): string | null {
  if (chatPrompt === null || chatPrompt === '' || (chatDrafts[key] ?? '') !== '') return null;
  return chatPrompt;
}
