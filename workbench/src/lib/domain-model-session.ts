/**
 * Pure session helpers for real-time Domain Modeling receipts & conflict guards
 * during `/grill-with-docs` and `grilling` Decision Tickets (Spec #33, Ticket #39).
 */
import type {
  DomainDocConflict,
  DomainDocProposal,
  DomainDocReceipt,
} from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import {
  DOMAIN_DOC_RECEIPT_SCHEMA,
  DOMAIN_DOC_TOOL_NAME,
} from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import type { ResearchQuestionAnswer } from './canvas-question.ts';

export interface ScopedDomainDocProposal extends DomainDocProposal {
  /** If set, this proposal is only applied when the user selects the matching option label. */
  whenSelectedOption?: string;
}

export interface DomainDocConflictBlockState {
  proposal: DomainDocProposal;
  conflicts: DomainDocConflict[];
  requiresAuthorization: 'authorizeRevision' | 'authorizeSupersede';
  roundKey?: string;
  callId?: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeScopedDomainProposals(raw: unknown): ScopedDomainDocProposal[] {
  if (!Array.isArray(raw)) return [];
  const out: ScopedDomainDocProposal[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (item.target !== 'glossary' && item.target !== 'adr') continue;
    out.push({
      ...(typeof item.id === 'string' && item.id.trim() ? { id: item.id.trim() } : {}),
      target: item.target,
      action: item.action === 'revise' || item.action === 'supersede' ? item.action : 'add',
      ...(typeof item.term === 'string' ? { term: item.term } : {}),
      ...(typeof item.section === 'string' ? { section: item.section } : {}),
      ...(typeof item.definition === 'string' ? { definition: item.definition } : {}),
      ...(Array.isArray(item.avoid)
        ? { avoid: item.avoid.filter((v): v is string => typeof v === 'string') }
        : typeof item.avoid === 'string'
          ? { avoid: item.avoid }
          : {}),
      ...(typeof item.adrTitle === 'string' ? { adrTitle: item.adrTitle } : {}),
      ...(typeof item.adrSlug === 'string' ? { adrSlug: item.adrSlug } : {}),
      ...(typeof item.adrDecision === 'string' ? { adrDecision: item.adrDecision } : {}),
      ...(Array.isArray(item.consideredOptions)
        ? { consideredOptions: item.consideredOptions.filter((v): v is string => typeof v === 'string') }
        : {}),
      ...(Array.isArray(item.consequences)
        ? { consequences: item.consequences.filter((v): v is string => typeof v === 'string') }
        : {}),
      ...(typeof item.conflictsWithAdr === 'string' ? { conflictsWithAdr: item.conflictsWithAdr } : {}),
      ...(typeof item.supersedesAdr === 'string' ? { supersedesAdr: item.supersedesAdr } : {}),
      ...(typeof item.rationale === 'string' ? { rationale: item.rationale } : {}),
      ...(typeof item.whenSelectedOption === 'string' && item.whenSelectedOption.trim()
        ? { whenSelectedOption: item.whenSelectedOption.trim() }
        : {}),
    });
  }
  return out;
}

/**
 * Determine which domain proposals attached to a Q&A round were adopted by the user's answer batch.
 */
export function collectAdoptedDomainProposals(
  questions: ReadonlyArray<{ id: string; domainProposals?: readonly ScopedDomainDocProposal[] }>,
  answers: readonly ResearchQuestionAnswer[],
): ScopedDomainDocProposal[] {
  const answerById = new Map(answers.map((a) => [a.id, a]));
  const adopted: ScopedDomainDocProposal[] = [];

  for (const question of questions) {
    const proposals = question.domainProposals;
    if (!Array.isArray(proposals) || proposals.length === 0) continue;
    const ans = answerById.get(question.id);
    const selected = ans?.selected ?? [];

    for (const proposal of proposals) {
      if (proposal.whenSelectedOption) {
        if (selected.includes(proposal.whenSelectedOption)) {
          adopted.push(proposal);
        }
      } else if (selected.length > 0 || Boolean(ans?.custom?.trim())) {
        adopted.push(proposal);
      }
    }
  }
  return adopted;
}

function isDomainDocReceipt(value: unknown): value is DomainDocReceipt {
  if (!isRecord(value)) return false;
  return (
    value.schema_version === DOMAIN_DOC_RECEIPT_SCHEMA
    && typeof value.receiptId === 'string'
    && (value.target === 'glossary' || value.target === 'adr')
    && typeof value.relativePath === 'string'
  );
}

/**
 * Extract applied `DomainDocReceipt` objects emitted by `apply_domain_doc_update` tool calls in a session log.
 */
export function extractDomainReceiptsFromLog(log: string | null | undefined): DomainDocReceipt[] {
  if (!log) return [];
  const receipts: DomainDocReceipt[] = [];
  const seen = new Set<string>();

  for (const rawLine of log.split('\n')) {
    if (!rawLine.trim()) continue;
    let ev: { type?: string; data?: Record<string, unknown> };
    try {
      ev = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (ev.type !== 'tool/result') continue;
    const toolName = typeof ev.data?.name === 'string' ? ev.data.name : '';
    if (toolName && toolName !== DOMAIN_DOC_TOOL_NAME) continue;
    const msg = ev.data?.message as { isError?: boolean; content?: unknown[] } | undefined;
    if (!msg || msg.isError === true || !Array.isArray(msg.content)) continue;
    const text = msg.content
      .filter((part): part is { type: string; text: string } => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
    if (!text.trim()) continue;
    try {
      const parsed = JSON.parse(text) as { receipt?: unknown };
      if (isDomainDocReceipt(parsed.receipt) && !seen.has(parsed.receipt.receiptId)) {
        seen.add(parsed.receipt.receiptId);
        receipts.push(parsed.receipt);
      }
    } catch {
      continue;
    }
  }
  return receipts;
}

export function mergeDomainReceipts(
  existing: readonly DomainDocReceipt[] | undefined,
  incoming: readonly DomainDocReceipt[],
): DomainDocReceipt[] {
  const byId = new Map<string, DomainDocReceipt>();
  for (const item of existing ?? []) {
    byId.set(item.receiptId, item);
  }
  for (const item of incoming) {
    const prev = byId.get(item.receiptId);
    byId.set(item.receiptId, prev ? { ...item, undone: prev.undone || item.undone } : item);
  }
  return [...byId.values()];
}

export function markDomainReceiptUndone(
  receipts: readonly DomainDocReceipt[] | undefined,
  receiptId: string,
): DomainDocReceipt[] {
  return (receipts ?? []).map((item) => (
    item.receiptId === receiptId ? { ...item, undone: true } : item
  ));
}
