/**
 * Frontend Offline Sandboxed HTML Bridge & Fail-Closed postMessage Dispatcher
 * (Spec #33, ADR-0005, Ticket #45; directly reusable by Ticket #46 `/teach`).
 */
import {
  OFFLINE_SANDBOX_API_BASE,
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_CSP,
  OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
  OFFLINE_SANDBOX_IFRAME_ATTR,
  WHITELISTED_SANDBOX_MESSAGE_TYPES,
  validateExternalLinkUrl,
  validateSandboxExternalLinkRequest,
  validateSandboxPostMessage,
  type AuditSelectCandidateMessage,
  type TeachNavigateLocalMessage,
  type TeachSubmitQuizSummaryMessage,
  type WhitelistedSandboxMessage,
} from '../../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs';

export {
  OFFLINE_SANDBOX_API_BASE,
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_CSP,
  OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
  OFFLINE_SANDBOX_IFRAME_ATTR,
  WHITELISTED_SANDBOX_MESSAGE_TYPES,
  validateExternalLinkUrl,
  validateSandboxExternalLinkRequest,
  validateSandboxPostMessage,
};

export type {
  AuditSelectCandidateMessage,
  TeachNavigateLocalMessage,
  TeachSubmitQuizSummaryMessage,
  WhitelistedSandboxMessage,
};

export interface SandboxExternalLinkRequest {
  url: string;
  hostname: string;
  label: string;
}

export interface SandboxWindowMessageHandlers {
  expectedSource: MessageEventSource | null;
  bridgeNonce?: string | null;
  onSelectCandidate?: (message: AuditSelectCandidateMessage) => void;
  onTeachNavigateLocal?: (message: TeachNavigateLocalMessage) => void;
  onTeachSubmitQuizSummary?: (message: TeachSubmitQuizSummaryMessage) => void;
  onExternalLinkRequest?: (request: SandboxExternalLinkRequest) => void;
  onRejected?: (reason: string, raw: unknown) => void;
}

export type SandboxDispatchOutcome =
  | { outcome: 'ignored_source' }
  | { outcome: 'accepted'; message: WhitelistedSandboxMessage }
  | { outcome: 'external_link'; request: SandboxExternalLinkRequest }
  | { outcome: 'rejected'; reason: string };

/**
 * Pure, fail-closed dispatcher for `window` `message` events originating from
 * an `<iframe sandbox="allow-scripts">` viewer.
 */
export function dispatchSandboxWindowMessage(
  event: { source: MessageEventSource | null; data: unknown },
  handlers: SandboxWindowMessageHandlers,
): SandboxDispatchOutcome {
  if (!handlers.expectedSource || event.source !== handlers.expectedSource) {
    return { outcome: 'ignored_source' };
  }

  // Check host-injected nonce-bound external link click interception first.
  const rawObj = event.data && typeof event.data === 'object' ? (event.data as Record<string, unknown>) : null;
  if (rawObj && rawObj.type === OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT) {
    if (!handlers.bridgeNonce) {
      handlers.onRejected?.('missing_bridge_nonce', event.data);
      return { outcome: 'rejected', reason: 'missing_bridge_nonce' };
    }
    const linkCheck = validateSandboxExternalLinkRequest(event.data, handlers.bridgeNonce);
    if (!linkCheck.ok) {
      handlers.onRejected?.(linkCheck.reason, event.data);
      return { outcome: 'rejected', reason: linkCheck.reason };
    }
    const request: SandboxExternalLinkRequest = {
      url: linkCheck.url,
      hostname: linkCheck.hostname,
      label: linkCheck.label,
    };
    handlers.onExternalLinkRequest?.(request);
    return { outcome: 'external_link', request };
  }

  // Strictly validate against the 3 ADR-0005 whitelisted message schemas.
  const validated = validateSandboxPostMessage(event.data);
  if (!validated.ok) {
    handlers.onRejected?.(validated.reason, event.data);
    return { outcome: 'rejected', reason: validated.reason };
  }

  const msg = validated.message;
  if (msg.type === 'audit:select-candidate') {
    handlers.onSelectCandidate?.(msg);
  } else if (msg.type === 'teach:navigate-local') {
    handlers.onTeachNavigateLocal?.(msg);
  } else if (msg.type === 'teach:submit-quiz-summary') {
    handlers.onTeachSubmitQuizSummary?.(msg);
  }
  return { outcome: 'accepted', message: msg };
}

export interface AssembledSandboxResponse {
  ok: boolean;
  workspaceId: string;
  relativePath: string;
  html: string;
  csp: string;
  bridgeNonce: string;
  strippedCdnCount: number;
  inlinedAssetCount: number;
}

export async function assembleWorkspaceSandboxHtmlApi(
  workspaceId: string,
  relativePath: string,
  options?: { mode?: 'audit' | 'teach'; reportId?: string; title?: string },
): Promise<AssembledSandboxResponse> {
  const response = await fetch(`${OFFLINE_SANDBOX_API_BASE}/assemble`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceId,
      relativePath,
      mode: options?.mode ?? 'audit',
      ...(options?.reportId ? { reportId: options.reportId } : {}),
      ...(options?.title ? { title: options.title } : {}),
    }),
  });
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : `装配离线沙箱页面失败（HTTP ${response.status}）`);
  }
  return payload as unknown as AssembledSandboxResponse;
}

export async function openConfirmedExternalUrlApi(url: string): Promise<{ ok: boolean; url: string; opened: boolean }> {
  const checked = validateExternalLinkUrl(url);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  const response = await fetch(`${OFFLINE_SANDBOX_API_BASE}/open-external`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: checked.url, confirmed: true }),
  });
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : `打开外部链接失败（HTTP ${response.status}）`);
  }
  return {
    ok: payload.ok !== false,
    url: typeof payload.url === 'string' ? payload.url : checked.url,
    opened: payload.opened !== false,
  };
}
