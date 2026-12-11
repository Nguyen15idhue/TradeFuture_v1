import { audit } from '../audit.js';
import { parseCommand } from '../commands/parser.js';
import type { CommandResult } from '../commands/service.js';
import { resolveSymbol } from '../commands/ask.js';
import { REFUSAL_ANSWER, classifyIntent, type ChatIntent } from './intent.js';
import type { AskService } from './askService.js';
import type { ExecuteService } from './executeService.js';
import { DraftStore, type DraftPreview } from './drafts.js';

export type ChatMode = 'ask' | 'execute';

export interface ChatResponse {
  mode: ChatMode;
  intent?: ChatIntent | string;
  answer?: string;
  citations?: string[];
  data?: unknown;
  action?: string;
  draftId?: string;
  preview?: DraftPreview;
  reply?: string;
  ok?: boolean;
  code?: string;
}

const READ_ONLY_COMMANDS = new Set(['allsymbol', 'onesymbol', 'ask', 'status', 'risk', 'help', 'scout']);
const WRITE_COMMANDS = new Set(['plan', 'enter', 'close']);
const ASK_WRITE_INTENT = [
  /(?:đóng|dong|close)\s+(?:lệnh\s+)?[A-Z0-9]{2,15}USDT/i,
  /(?:vào lệnh|vao lenh|enter)\s+(?:pln_|[A-Z0-9]{2,15}USDT)/i,
  /(?:mua|bán|ban|long|short)\s+[A-Z0-9]{2,15}USDT/i
];

export function parseChatMode(value: unknown): ChatMode | null {
  if (value === undefined || value === null || value === '') return 'ask';
  const mode = String(value).toLowerCase();
  return mode === 'ask' || mode === 'execute' ? mode : null;
}

export class ChatService {
  constructor(
    private readonly ask: AskService,
    private readonly execute: ExecuteService,
    private readonly drafts: DraftStore,
    private readonly auditFn: typeof audit = audit
  ) {}

  async handle(mode: ChatMode, message: string): Promise<ChatResponse> {
    const intent = classifyIntent(message);
    const response = mode === 'ask' ? await this.handleAsk(message, intent) : await this.handleExecute(message, intent);
    await this.auditFn('chat_turn', { mode, intent: response.intent ?? intent.intent, chars: message.length });
    return response;
  }

  private async handleAsk(message: string, intent: ReturnType<typeof classifyIntent>): Promise<ChatResponse> {
    if (ASK_WRITE_INTENT.some((pattern) => pattern.test(message))) {
      return { mode: 'ask', intent: 'refuse', answer: 'ASK chỉ đọc. Chuyển sang EXECUTE nếu muốn thao tác lệnh (vẫn cần xác nhận 2 bước).', citations: [] };
    }
    if (message.trim().startsWith('/')) {
      const parsed = parseCommand(message);
      if (parsed.kind !== 'command') return { mode: 'ask', intent: 'clarify', answer: parsed.kind === 'invalid' ? parsed.reason : 'Dùng /help để xem command đọc.', citations: [] };
      if (WRITE_COMMANDS.has(parsed.name)) {
        return { mode: 'ask', intent: 'refuse', answer: 'ASK chỉ đọc. Chuyển sang EXECUTE nếu muốn thao tác lệnh (vẫn cần xác nhận 2 bước).', citations: [] };
      }
      if (!READ_ONLY_COMMANDS.has(parsed.name)) {
        return { mode: 'ask', intent: 'clarify', answer: 'Command này không có trong ASK. Dùng /help.', citations: [] };
      }
      return this.fromAsk(parsed.name === 'scout' ? await this.ask.scout(parsed.args) : await this.routeAsk(parsed.name, parsed.args), parsed.name);
    }

    if (intent.intent === 'refuse') return { mode: 'ask', intent: 'refuse', answer: REFUSAL_ANSWER, citations: [] };
    if (intent.intent === 'clarify') {
      return { mode: 'ask', intent: 'clarify', answer: 'Câu hỏi chưa đủ rõ. Bạn muốn hỏi kiến thức hệ thống, dữ liệu một symbol, hay tin tức?', citations: [] };
    }
    if (intent.intent === 'knowledge') return this.fromAsk(this.ask.knowledge(message), 'knowledge');
    if (intent.intent === 'external') return this.fromAsk(await this.ask.external(message), 'external');
    return this.fromAsk(await this.ask.data(message), 'data');
  }

  private async handleExecute(message: string, intent: ReturnType<typeof classifyIntent>): Promise<ChatResponse> {
    if (message.trim().startsWith('/')) {
      const parsed = parseCommand(message);
      if (parsed.kind !== 'command') return { mode: 'execute', intent: 'clarify', reply: parsed.kind === 'invalid' ? parsed.reason : 'Dùng /help.', ok: false };
      if (parsed.name === 'plan') return this.fromExecute('plan', await this.execute.plan(parsed.args));
      if (parsed.name === 'enter') {
        const preview = this.execute.previewEnter(parsed.args[0] ?? '');
        if (!preview.ok || !preview.preview) return { mode: 'execute', intent: 'execute', reply: preview.code ?? 'PLAN_NOT_FOUND', ok: false, code: preview.code };
        const draft = this.drafts.create('enter', preview.preview);
        return { mode: 'execute', intent: 'execute', action: 'enter', draftId: draft.id, preview: draft.preview, reply: 'Đã tạo draft vào lệnh. Xác nhận để gửi.', ok: true };
      }
      if (parsed.name === 'close') {
        const symbol = (parsed.args[0] ?? '').toUpperCase();
        const draft = this.drafts.create('close', this.execute.previewClose(symbol));
        return { mode: 'execute', intent: 'execute', action: 'close', draftId: draft.id, preview: draft.preview, reply: `Đã tạo draft đóng ${symbol}. Xác nhận để đóng.`, ok: true };
      }
      if (parsed.name === 'status' || parsed.name === 'risk') return this.fromExecute(parsed.name, await this.routeExecuteRead(parsed.name));
      if (parsed.name === 'help') return this.fromAsk(this.ask.help(), 'help', 'execute');
      if (parsed.name === 'scout') return this.fromAsk(await this.ask.scout(parsed.args), 'scout', 'execute');
      if (READ_ONLY_COMMANDS.has(parsed.name)) return this.fromAsk(await this.routeAsk(parsed.name, parsed.args), parsed.name, 'execute');
      return { mode: 'execute', intent: 'clarify', reply: 'Command không hợp lệ. Dùng /help.', ok: false };
    }

    const closeMatch = message.match(/(?:đóng|dong|close)\s+(?:lệnh\s+)?([A-Z0-9]{2,15}USDT)/i);
    if (closeMatch) {
      const symbol = closeMatch[1]!.toUpperCase();
      const draft = this.drafts.create('close', this.execute.previewClose(symbol));
      return { mode: 'execute', intent: 'execute', action: 'close', draftId: draft.id, preview: draft.preview, reply: `Đã tạo draft đóng ${symbol}. Xác nhận để đóng.`, ok: true };
    }
    const enterMatch = message.match(/(?:vào lệnh|vao lenh|enter)\s+(pln_[a-z0-9]+)/i);
    if (enterMatch) {
      const preview = this.execute.previewEnter(enterMatch[1]!);
      if (!preview.ok || !preview.preview) return { mode: 'execute', intent: 'execute', reply: preview.code ?? 'PLAN_NOT_FOUND', ok: false, code: preview.code };
      const draft = this.drafts.create('enter', preview.preview);
      return { mode: 'execute', intent: 'execute', action: 'enter', draftId: draft.id, preview: draft.preview, reply: 'Đã tạo draft vào lệnh. Xác nhận để gửi.', ok: true };
    }
    if (/(đã mấy lệnh|da may lenh|lời lỗ|loi lo|pnl|vị thế|vi the|risk|status)/i.test(message)) {
      const [status, risk] = await Promise.all([this.execute.status(), this.execute.risk()]);
      return { mode: 'execute', intent: 'data', reply: `${status.reply}\n${risk.reply}`, data: { status: status.data, risk: risk.data }, ok: status.ok && risk.ok };
    }
    const planMatch = message.match(/(?:tạo plan|tao plan|đánh giá|danh gia|plan)\s+([A-Z0-9]{2,15}USDT)\s*(\d{1,2})?/i);
    if (planMatch) {
      const args = [planMatch[1]!.toUpperCase(), planMatch[2] ?? '8'];
      return this.fromExecute('plan', await this.execute.plan(args));
    }
    if (intent.intent === 'refuse') return { mode: 'execute', intent: 'refuse', reply: REFUSAL_ANSWER, ok: false };
    return this.fromAsk(await this.ask.data(message), 'data', 'execute');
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
      // Never leave a draft stuck in `executing`: release it so the user can retry.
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

  private async routeAsk(name: string, args: string[]): Promise<CommandResult> {
    switch (name) {
      case 'allsymbol': return this.ask.allSymbol(args);
      case 'onesymbol': return this.ask.oneSymbol(args);
      case 'ask': return this.ask.ask(args);
      case 'status': return this.ask.status();
      case 'risk': return this.ask.risk();
      case 'scout': return this.ask.scout(args);
      case 'help': return this.ask.help();
      default: return { ok: false, code: 'UNKNOWN', reply: `Không hỗ trợ ${name}.` };
    }
  }

  private async routeExecuteRead(name: string): Promise<CommandResult> {
    return name === 'risk' ? this.execute.risk() : this.execute.status();
  }

  private fromAsk(result: CommandResult, intent: string, mode: ChatMode = 'ask'): ChatResponse {
    const data = result.data as { citations?: string[] } | undefined;
    return {
      mode,
      intent,
      answer: result.reply,
      citations: data?.citations ?? [],
      data: result.data,
      ok: result.ok,
      code: result.code
    };
  }

  private fromExecute(action: string, result: CommandResult): ChatResponse {
    return { mode: 'execute', intent: action, action, reply: result.reply, data: result.data, ok: result.ok, code: result.code };
  }
}

/** Small helper for natural-language "đóng lệnh X" outside the chat service. */
export function symbolFromText(message: string): string | null {
  return resolveSymbol(message);
}
