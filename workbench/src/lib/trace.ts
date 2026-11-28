// Read-only projection of a dsh session log (JSONL). The log is the same
// wire shape the host bridge serves; this parser never writes and never
// interprets an evidence answer. Unknown events stay visible as raw rows.

export type TraceRole = 'user' | 'assistant' | 'tool' | 'turn' | 'system' | 'event';

export interface TraceRow {
  index: number;
  type: string;
  role: TraceRole;
  title: string;
  text: string;
  tool?: string;
  status?: 'ok' | 'error' | 'running';
  seq: number | null;
  /** Harness turn this row belongs to; lets a row find its canvas node. */
  turn: number | null;
}

const MAX_ROWS = 400;
const MAX_TEXT = 4000;

function asRecord(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function textOfContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((block) => {
        if (typeof block === 'string') return block;
        const record = asRecord(block);
        if (record === null) return '';
        if (typeof record.text === 'string') return record.text;
        if (typeof record.content === 'string') return record.content;
        if (record.type === 'tool_use' || record.type === 'tool-call') {
          return `[tool] ${String(record.name ?? record.tool ?? 'tool')} ${JSON.stringify(record.input ?? record.arguments ?? {})}`;
        }
        if (record.type === 'tool_result') return textOfContent(record.content);
        return '';
      })
      .filter((part) => part !== '')
      .join('\n');
  }
  const record = asRecord(value);
  if (record !== null) {
    if (typeof record.text === 'string') return record.text;
    if (record.content !== undefined) return textOfContent(record.content);
  }
  return '';
}

function clip(value: string): string {
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
}

function eventType(event: Record<string, any>): string {
  return typeof event.type === 'string' ? event.type : 'event';
}

function rowOf(event: Record<string, any>, index: number, turn: number | null): TraceRow | null {
  const type = eventType(event);
  if (type === 'session') return null;
  const data = asRecord(event.data) ?? event;
  const seq = typeof event.seq === 'number' ? event.seq : null;
  const base = { index, type, seq, turn };

  if (type === 'user/message' || type === 'user_message') {
    return { ...base, role: 'user', title: type, text: clip(textOfContent(data.content ?? data.text ?? data)) };
  }
  if (type === 'assistant/message' || type === 'assistant_message') {
    return { ...base, role: 'assistant', title: type, text: clip(textOfContent(data.content ?? data.text ?? data.message ?? data)) };
  }
  if (type === 'tool/call' || type === 'tool_call' || type === 'tool/use' || type === 'tool_use') {
    const name = String(data.name ?? data.tool ?? data.toolName ?? 'tool');
    const query = data.query ?? data.input ?? data.arguments ?? '';
    return { ...base, role: 'tool', title: name, tool: name, status: 'running', text: clip(typeof query === 'string' ? query : JSON.stringify(query)) };
  }
  if (type === 'tool/result' || type === 'tool_result') {
    const name = String(data.name ?? data.tool ?? data.toolName ?? 'tool');
    const isError = data.isError === true || data.is_error === true || data.error !== undefined;
    return { ...base, role: 'tool', title: name, tool: name, status: isError ? 'error' : 'ok', text: clip(textOfContent(data.content ?? data.result ?? data.output ?? data)) };
  }
  if (type === 'turn/start' || type === 'turn_start') {
    return { ...base, role: 'turn', title: '回合开始', text: typeof data.turn === 'number' ? `turn ${data.turn}` : '' };
  }
  if (type === 'turn/end' || type === 'turn_end') {
    return { ...base, role: 'turn', title: '回合结束', text: typeof data.turn === 'number' ? `turn ${data.turn}` : '' };
  }
  if (type.includes('error')) {
    return { ...base, role: 'event', title: type, status: 'error', text: clip(textOfContent(data.error ?? data.message ?? data)) };
  }
  return {
    ...base,
    role: 'event',
    title: type,
    text: clip(textOfContent(data.content ?? data.text ?? data.message ?? '')),
  };
}

export function traceRowsFromJsonl(text: string): TraceRow[] {
  const rows: TraceRow[] = [];
  const lines = text.split('\n');
  let currentTurn: number | null = null;
  for (const line of lines) {
    if (line.trim() === '') continue;
    let event: Record<string, any> | null = null;
    try {
      event = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (event === null) continue;
    const data = asRecord(event.data) ?? event;
    if ((event.type === 'turn/start' || event.type === 'turn_start') && typeof data.turn === 'number') {
      currentTurn = data.turn;
    }
    const row = rowOf(event, rows.length, currentTurn);
    if (row !== null) rows.push(row);
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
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
