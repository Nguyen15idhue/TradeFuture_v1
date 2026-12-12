import { getControlToken } from './api';

export type ChatMode = 'ask' | 'execute';

export interface ChatStreamEvent {
  type: 'open' | 'stage' | 'reasoning' | 'tool_call' | 'tool_result' | 'delta' | 'done' | 'error';
  ts: number;
  phase?: 'thinking' | 'tool' | 'answering' | 'done';
  label?: string;
  name?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  ms?: number;
  text?: string;
  response?: ChatResponse;
  message?: string;
}

export interface ChatResponse {
  mode: ChatMode;
  sessionId?: string;
  intent?: string;
  answer?: string;
  reply?: string;
  citations?: string[];
  action?: string;
  draftId?: string;
  preview?: Record<string, unknown>;
  ok?: boolean;
  code?: string;
  tools?: string[];
  data?: unknown;
}

export interface ChatHistoryMessage {
  id: number;
  ts: number;
  role: 'user' | 'assistant';
  content: string;
  meta: { mode?: string; tools?: string[]; planId?: string | null; draftId?: string | null } | null;
}

export interface ChatSessionSummary {
  id: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  messages: number;
}

export interface TraceStep {
  kind: string;
  text: string;
  status?: string;
}

/**
 * One-line summary for the collapsed agent trace (reasoning + tool calls).
 * While streaming it shows the active step; afterwards it shows the step count
 * and the tool chain, like OpenCode's collapsed "worked for ..." line.
 */
export function summarizeTrace(steps: TraceStep[] | undefined, tools: string[] | undefined, streaming: boolean): string {
  const list = steps ?? [];
  if (streaming) {
    const active = [...list].reverse().find((step) => step.kind !== 'done');
    if (active?.text) {
      const text = active.text.replace(/\s+/g, ' ').trim();
      return text.length > 96 ? `${text.slice(0, 96)}…` : text;
    }
    return 'Đang xử lý…';
  }
  if (list.some((step) => step.kind === 'error' || step.status === 'error')) {
    return `Quá trình · ${list.length} bước · có lỗi`;
  }
  const toolText = tools?.length ? ` · ${tools.join(' → ')}` : '';
  return `Quá trình · ${list.length} bước${toolText}`;
}

const authHeaders = (): Record<string, string> => {
  const token = getControlToken();
  return token ? { 'x-control-token': token } : {};
};

/** POST /api/chat/stream and dispatch each SSE frame. */
export async function streamChat(input: {
  mode: ChatMode;
  message: string;
  sessionId: string;
  onEvent: (event: ChatStreamEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ mode: input.mode, message: input.message, sessionId: input.sessionId }),
    signal: input.signal
  });
  if (!response.ok || !response.body) throw new Error(`API ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const eventLine = frame.split('\n').find((line) => line.startsWith('event: '));
      const dataLine = frame.split('\n').filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n');
      if (eventLine && dataLine) {
        try {
          input.onEvent({ ...(JSON.parse(dataLine) as ChatStreamEvent), type: eventLine.slice(7) as ChatStreamEvent['type'] });
        } catch {
          // A malformed frame must not abort the answer.
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
}

export async function fetchSessions(): Promise<ChatSessionSummary[]> {
  const response = await fetch('/api/chat/sessions', { headers: authHeaders() });
  if (!response.ok) return [];
  const body = (await response.json()) as { sessions?: ChatSessionSummary[] };
  return body.sessions ?? [];
}

export async function fetchSessionMessages(sessionId: string): Promise<ChatHistoryMessage[]> {
  const response = await fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, { headers: authHeaders() });
  if (!response.ok) return [];
  const body = (await response.json()) as { messages?: ChatHistoryMessage[] };
  return body.messages ?? [];
}
