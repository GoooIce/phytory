// Read-only projection of a dsh session log (JSONL). The log is the same
// wire shape the host bridge serves; this parser never writes and never
// interprets an evidence answer. Unknown events stay visible as raw rows.

import {
  parseSessionJsonl,
  type ParsedSession,
  type TraceRole,
  type TraceRow,
} from './session-turns.ts';

export type { TraceRole, TraceRow };

export function traceRowsFromJsonl(input: string | ParsedSession): TraceRow[] {
  if (typeof input !== 'string') {
    return input.traceRows ?? [];
  }
  return parseSessionJsonl(input, { includeTrace: true }).traceRows ?? [];
}

export function traceSummary(rows: TraceRow[]): { turns: number; user: number; assistant: number; tools: number; errors: number } {
  return {
    turns: rows.filter((row) => row.role === 'turn' && row.title === '回合开始').length,
    user: rows.filter((row) => row.role === 'user').length,
    assistant: rows.filter((row) => row.role === 'assistant').length,
    tools: rows.filter((row) => row.role === 'tool').length,
    errors: rows.filter((row) => row.status === 'error').length,
  };
}
