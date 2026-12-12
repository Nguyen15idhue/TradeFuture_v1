import { audit } from '../audit.js';
import { logger } from '../util/logger.js';
import type { CommandResult } from '../commands/service.js';
import type { ExecuteService } from './executeService.js';
import { DraftStore, type DraftPreview } from './drafts.js';
import type { AgentEvent, AgentMode, AgentRunResult, AgentService } from './agent.js';
import type { ChatHistoryStore } from './history.js';

export type ChatMode = AgentMode;

export interface ChatResponse {
  mode: ChatMode;
  intent?: string;
  answer?: string;
  citations?: string[];
  data?: unknown;
  action?: string;
  draftId?: string;
  preview?: DraftPreview;
  reply?: string;
  ok?: boolean;
  code?: string;
  sessionId?: string;
  tools?: string[];
}

export interface ChatStreamEvent {
  type: 'stage' | 'reasoning' | 'tool_call' | 'tool_result' | 'delta' | 'done' | 'error';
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

export type ChatEmit = (event: ChatStreamEvent) => void;

export function parseChatMode(value: unknown): ChatMode | null {
  if (value === undefined || value === null || value === '') return 'ask';
  const mode = String(value).toLowerCase();
  return mode === 'ask' || mode === 'execute' ? mode : null;
}

const toResponse = (mode: ChatMode, result: AgentRunResult, sessionId: string): ChatResponse => {
  const base: ChatResponse = {
    mode,
    intent: 'agent',
    answer: result.answer,
    citations: result.citations,
    tools: result.usedTools,
    sessionId,
    data: result.data
  };
  if (mode === 'ask') return base;
  return {
    ...base,
    action: result.draft?.action ?? (result.planId ? 'plan' : undefined),
    draftId: result.draft?.draftId,
    preview: result.draft?.preview as DraftPreview | undefined,
    reply: result.answer,
    ok: true
  };
};

/**
 * Agent-backed chat: the model chooses tools; code executes them. There is no
 * keyword router here. ASK and EXECUTE differ by which tool list the agent gets,
 * so ASK cannot reach a write tool even if the model asks for one.
 */
export class ChatService {
  constructor(
    private readonly agent: AgentService,
    private readonly execute: ExecuteService,
    private readonly drafts: DraftStore,
    private readonly history: ChatHistoryStore,
    private readonly auditFn: typeof audit = audit
  ) {}

  async handle(mode: ChatMode, message: string, sessionId = 'default'): Promise<ChatResponse> {
    const prior = await this.history.messages(sessionId, 40);
    const summary = await this.history.summary(sessionId);
    let result: AgentRunResult;
    try {
      result = await this.agent.run({
        mode,
        message,
        history: prior.map((row) => ({ role: row.role, content: row.content, ts: row.ts })),
        summary
      });
    } catch (error) {
      const code = error instanceof Error && error.message.startsWith('AI_UNAVAILABLE') ? 'AI_UNAVAILABLE' : 'AGENT_ERROR';
      logger.warn('chat_turn_failed', { mode, code, error });
      return {
        mode,
        intent: 'agent',
        ok: false,
        code,
        reply: error instanceof Error ? error.message : 'agent error',
        answer: error instanceof Error ? error.message : 'agent error',
        sessionId
      };
    }
    const response = toResponse(mode, result, sessionId);
    await this.auditFn('chat_turn', { mode, tools: result.usedTools.join(','), chars: message.length });
    await this.persist(sessionId, message, response, result);
    return response;
  }

  async handleStream(mode: ChatMode, message: string, emit: ChatEmit, sessionId = 'default'): Promise<ChatResponse> {
    const prior = await this.history.messages(sessionId, 40);
    const summary = await this.history.summary(sessionId);
    emit({ type: 'stage', phase: 'thinking', label: 'Đang suy nghĩ…', ts: Date.now() });

    const onAgentEvent = (event: AgentEvent): void => {
      if (event.type === 'reasoning') {
        emit({ type: 'reasoning', text: event.text, ts: event.ts });
        return;
      }
      if (event.type === 'tool_call') {
        emit({ type: 'tool_call', name: event.name, args: event.args, ts: event.ts });
        return;
      }
      if (event.type === 'tool_result') {
        emit({ type: 'tool_result', name: event.name, ok: event.ok, summary: event.summary, ms: event.ms, ts: event.ts });
        return;
      }
      if (event.type === 'answer') {
        emit({ type: 'stage', phase: 'answering', label: 'Đang trả lời…', ts: event.ts });
        for (const line of event.text.split(/\n/)) emit({ type: 'delta', text: `${line}\n`, ts: Date.now() });
      }
    };

    let result: AgentRunResult;
    try {
      result = await this.agent.run({
        mode,
        message,
        history: prior.map((row) => ({ role: row.role, content: row.content, ts: row.ts })),
        summary,
        emit: onAgentEvent
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : 'agent error';
      logger.warn('chat_turn_failed', { mode, code: 'AGENT_ERROR', stream: true, error });
      emit({ type: 'error', message: text, ts: Date.now() });
      const response: ChatResponse = { mode, intent: 'agent', ok: false, code: 'AGENT_ERROR', answer: text, reply: text, sessionId };
      await this.persist(sessionId, message, response, null);
      return response;
    }
    const response = toResponse(mode, result, sessionId);
    emit({ type: 'done', response, phase: 'done', label: 'Xong', ts: Date.now() });
    await this.auditFn('chat_turn', { mode, tools: result.usedTools.join(','), chars: message.length, stream: true });
    await this.persist(sessionId, message, response, result);
    return response;
  }

  async confirm(draftId: string): Promise<ChatResponse> {
    const claim = this.drafts.claim(draftId);
    if (!claim.ok || !claim.draft) {
      return { mode: 'execute', ok: false, code: claim.code, reply: claim.code === 'DRAFT_EXPIRED' ? 'Draft đã hết hạn.' : 'Không tìm thấy draft.' };
    }
    if (claim.already) {
      return { mode: 'execute', action: claim.draft.action, draftId, ok: true, reply: claim.draft.reply ?? 'Draft đã được xác nhận trước đó.', data: claim.draft.result };
    }
    const draft = claim.draft;
    let result: CommandResult;
    try {
      result = draft.action === 'close'
        ? await this.execute.close(draft.preview.symbol ?? '')
        : await this.execute.enter(draft.preview.planId ?? '');
    } catch (error) {
      const reply = `Thực thi thất bại: ${error instanceof Error ? error.message : 'unknown'}`;
      this.drafts.finish(draft.id, reply, null, false);
      return { mode: 'execute', action: draft.action, draftId, ok: false, code: 'EXECUTION_ERROR', reply };
    }
    this.drafts.finish(draft.id, result.reply, result.data, result.ok);
    return { mode: 'execute', action: draft.action, draftId, ok: result.ok, code: result.code, reply: result.reply, data: result.data };
  }

  cancel(draftId: string): ChatResponse {
    const draft = this.drafts.cancel(draftId);
    return { mode: 'execute', action: draft?.action, draftId, ok: Boolean(draft), reply: draft ? 'Đã huỷ draft.' : 'Không tìm thấy draft.' };
  }

  /** Persist the turn and refresh the long-term summary when the history grows. */
  private async persist(sessionId: string, message: string, response: ChatResponse, result: AgentRunResult | null): Promise<void> {
    const meta = {
      mode: response.mode,
      tools: result?.usedTools ?? [],
      planId: result?.planId ?? null,
      draftId: result?.draft?.draftId ?? null
    };
    await this.history.append(sessionId, 'user', message, { mode: response.mode });
    await this.history.append(sessionId, 'assistant', response.answer ?? response.reply ?? '', meta);
    try {
      const all = await this.history.messages(sessionId, 200);
      if (all.length >= 12 && all.length % 6 === 0) {
        const summary = await this.agent.summarize(all.map((row) => ({ role: row.role, content: row.content, ts: row.ts })));
        if (summary) await this.history.setSummary(sessionId, summary);
      }
    } catch {
      // Summary is an optimisation; never fail the answer because of it.
    }
  }
}
