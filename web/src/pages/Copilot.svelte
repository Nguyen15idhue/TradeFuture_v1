<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import {
    fetchSessionMessages,
    fetchSessions,
    streamChat,
    summarizeTrace,
    type ChatHistoryMessage,
    type ChatMode,
    type ChatResponse,
    type ChatSessionSummary,
    type ChatStreamEvent
  } from '../lib/chat';
  import type { Navigate } from '../lib/nav';
  import { renderMarkdown } from '../lib/markdown';

  interface Props {
    navigate: Navigate;
  }
  const { navigate }: Props = $props();

  type Mode = ChatMode;
  interface DraftPreview {
    symbol?: string;
    planId?: string;
    side?: 'LONG' | 'SHORT';
    qty?: number;
    riskPct?: number;
    sl?: number;
    tp1?: number;
    tp2?: number;
    tier?: string;
  }
  interface DraftCard {
    draftId: string;
    action: string;
    preview: DraftPreview;
  }
  interface Step {
    kind: 'thinking' | 'reasoning' | 'tool' | 'answer' | 'error' | 'done';
    name?: string;
    text: string;
    status?: 'start' | 'done' | 'error';
    ok?: boolean;
    ms?: number;
    ts: number;
  }
  interface Message {
    role: 'user' | 'assistant';
    text: string;
    mode?: Mode;
    intent?: string;
    citations?: string[];
    draft?: DraftCard;
    code?: string;
    steps?: Step[];
    tools?: string[];
    streaming?: boolean;
    /** Trace (reasoning + tool calls) is expanded while streaming. */
    traceOpen?: boolean;
    /** The user toggled the trace; stop auto-collapsing it. */
    tracePinned?: boolean;
  }

  const WELCOME = 'ASK chỉ đọc: kiến thức hệ thống, dữ liệu, tin tức có nguồn. EXECUTE được tạo plan/draft nhưng luôn cần bạn bấm Xác nhận.';

  const suggestions: Record<Mode, string[]> = {
    ask: [
      'Quét toàn bộ symbol, chọn 1 lệnh tốt nhất giữ 4 tiếng và giải thích',
      'Lệnh nào đang mở và lời lỗ ra sao?',
      'Tin gì đang tác động BTC?',
      '7 gate là gì và vì sao kèo BNB chưa vào được?'
    ],
    execute: [
      'Tạo plan XRPUSDT 12h short',
      'Đóng lệnh BNBUSDT',
      'Đã mấy lệnh, lời lỗ?',
      'Tạo plan BTCUSDT 8h long rồi đưa tôi xác nhận'
    ]
  };

  const SESSION_KEY = 'copilot.chatSession';
  const newSessionId = (): string => `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const prettyArgs = (args: Record<string, unknown> | undefined): string => {
    if (!args) return '';
    return Object.entries(args)
      .filter(([, value]) => value !== undefined && value !== null && String(value).length > 0)
      .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(', ');
  };

  let mode = $state<Mode>('ask');
  let draft = $state('');
  let busy = $state(false);
  let sessionId = $state(newSessionId());
  let sessions = $state<ChatSessionSummary[]>([]);
  let showSessions = $state(false);
  let messages = $state<Message[]>([{ role: 'assistant', mode: 'ask', text: WELCOME }]);
  let controller: AbortController | null = null;
  let scroller: HTMLDivElement | null = null;

  onMount(() => {
    const storedMode = localStorage.getItem('copilot.chatMode');
    if (storedMode === 'execute') mode = 'execute';
    const storedSession = localStorage.getItem(SESSION_KEY);
    if (storedSession) {
      sessionId = storedSession;
      void loadSession(storedSession, false);
    }
    void refreshSessions();
    return () => controller?.abort();
  });

  $effect(() => {
    messages;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });

  function setMode(next: Mode): void {
    mode = next;
    try { localStorage.setItem('copilot.chatMode', next); } catch { /* storage unavailable */ }
  }

  async function refreshSessions(): Promise<void> {
    sessions = await fetchSessions();
  }

  async function loadSession(id: string, toggle = true): Promise<void> {
    sessionId = id;
    try { localStorage.setItem(SESSION_KEY, id); } catch { /* storage unavailable */ }
    const history: ChatHistoryMessage[] = await fetchSessionMessages(id);
    messages = history.length
      ? history.map((row) => ({
          role: row.role,
          mode: (row.meta?.mode === 'execute' ? 'execute' : 'ask') as Mode,
          text: row.content,
          citations: [],
          tools: row.meta?.tools
        }))
      : [{ role: 'assistant', mode: 'ask', text: WELCOME }];
    if (toggle) showSessions = false;
  }

  function startSession(): void {
    sessionId = newSessionId();
    try { localStorage.setItem(SESSION_KEY, sessionId); } catch { /* storage unavailable */ }
    messages = [{ role: 'assistant', mode: 'ask', text: WELCOME }];
    showSessions = false;
  }

  function updateLast(update: (message: Message) => Message): void {
    messages = messages.map((message, index) => (index === messages.length - 1 ? update(message) : message));
  }

  function pushStep(step: Step): void {
    updateLast((message) => ({ ...message, steps: [...(message.steps ?? []), step] }));
  }

  function finishTool(event: ChatStreamEvent): void {
    const summary = (event.summary ?? '').replace(/\s+/g, ' ').trim();
    updateLast((message) => ({
      ...message,
      steps: (message.steps ?? []).map((step) => (
        step.kind === 'tool' && step.name === event.name && step.status === 'start'
          ? {
              ...step,
              status: event.ok ? 'done' : 'error',
              ok: event.ok,
              ms: event.ms,
              text: summary ? `${step.name} · ${summary.slice(0, 600)}${summary.length > 600 ? '…' : ''}` : step.text
            }
          : step
      ))
    }));
  }

  async function send(text = draft): Promise<void> {
    const value = text.trim();
    if (!value || busy) return;
    draft = '';
    busy = true;
    messages = [...messages, { role: 'user', text: value }];
    messages = [...messages, { role: 'assistant', mode, text: '', steps: [], streaming: true, traceOpen: true }];
    controller = new AbortController();
    try {
      await streamChat({
        mode,
        message: value,
        sessionId,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'stage' && event.phase === 'thinking') {
            pushStep({ kind: 'thinking', text: event.label ?? 'Đang suy nghĩ…', ts: event.ts });
            return;
          }
          if (event.type === 'reasoning' && event.text) {
            pushStep({ kind: 'reasoning', text: event.text, ts: event.ts });
            return;
          }
          if (event.type === 'tool_call') {
            pushStep({
              kind: 'tool',
              name: event.name,
              text: `${event.name}(${prettyArgs(event.args)})`,
              status: 'start',
              ts: event.ts
            });
            return;
          }
          if (event.type === 'tool_result') {
            finishTool(event);
            return;
          }
          if (event.type === 'stage' && event.phase === 'answering') {
            pushStep({ kind: 'answer', text: event.label ?? 'Đang trả lời…', ts: event.ts });
            return;
          }
          if (event.type === 'delta' && event.text) {
            updateLast((message) => ({ ...message, text: message.text + event.text }));
            return;
          }
          if (event.type === 'error') {
            pushStep({ kind: 'error', text: event.message ?? 'lỗi', ts: event.ts });
            updateLast((message) => ({
              ...message,
              text: message.text || `Lỗi: ${event.message ?? 'unknown'}`,
              streaming: false,
              traceOpen: message.tracePinned ? message.traceOpen : false
            }));
            return;
          }
          if (event.type === 'done' && event.response) {
            const response = event.response as ChatResponse;
            updateLast((message) => ({
              ...message,
              mode: response.mode ?? message.mode,
              intent: response.intent,
              citations: response.citations ?? [],
              code: response.ok === false ? response.code : undefined,
              draft: response.draftId ? {
                draftId: response.draftId,
                action: response.action ?? 'execute',
                preview: (response.preview ?? {}) as DraftPreview
              } : undefined,
              tools: response.tools ?? message.tools,
              streaming: false,
              traceOpen: message.tracePinned ? message.traceOpen : false,
              text: message.text || response.answer || response.reply || '—'
            }));
          }
        }
      });
    } catch (error) {
      updateLast((message) => ({
        ...message,
        streaming: false,
        text: message.text || `Lỗi API: ${String(error)}`,
        steps: [...(message.steps ?? []), { kind: 'error', text: String(error), ts: Date.now() }]
      }));
    } finally {
      busy = false;
      controller = null;
      messages = messages.map((message) => (message.streaming
        ? { ...message, streaming: false, traceOpen: message.tracePinned ? message.traceOpen : false }
        : message));
      void refreshSessions();
    }
  }

  async function confirmDraft(draftId: string): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const response = await api<ChatResponse>('/api/chat/confirm', { method: 'POST', body: JSON.stringify({ draftId }) });
      messages = messages.map((message) => message.draft?.draftId === draftId ? { ...message, draft: undefined } : message);
      messages = [...messages, {
        role: 'assistant',
        mode: 'execute',
        text: response.reply ?? (response.ok ? 'Đã xác nhận.' : 'Xác nhận thất bại.'),
        code: response.ok === false ? response.code : undefined
      }];
    } catch (error) {
      messages = [...messages, { role: 'assistant', mode: 'execute', text: `Lỗi API: ${String(error)}` }];
    } finally {
      busy = false;
    }
  }

  async function cancelDraft(draftId: string): Promise<void> {
    await api('/api/chat/cancel', { method: 'POST', body: JSON.stringify({ draftId }) }).catch(() => null);
    messages = messages.map((message) => message.draft?.draftId === draftId
      ? { ...message, draft: undefined, text: `${message.text}\n(đã huỷ draft)` }
      : message);
  }

  function stepIcon(step: Step): string {
    if (step.kind === 'thinking') return '◌';
    if (step.kind === 'reasoning') return '✳';
    if (step.kind === 'error') return '!';
    if (step.kind === 'done') return '✓';
    if (step.kind === 'answer') return '✎';
    return step.status === 'done' ? '✓' : step.status === 'error' ? '!' : '⚙';
  }

  function setTraceOpen(index: number, open: boolean): void {
    messages = messages.map((message, position) => position === index ? { ...message, traceOpen: open } : message);
  }

  function pinTrace(index: number): void {
    messages = messages.map((message, position) => position === index ? { ...message, tracePinned: true } : message);
  }

  function traceIcon(message: Message): string {
    if (message.streaming) return '◌';
    if (message.steps?.some((step) => step.kind === 'error' || step.status === 'error')) return '!';
    return '✓';
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Copilot</h1>
    <p class="subline">ASK đọc · EXECUTE cần xác nhận 2 bước · không auto-trade</p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => { showSessions = !showSessions; void refreshSessions(); }}>
      Lịch sử phiên {sessions.length ? `(${sessions.length})` : ''}
    </button>
    <button class="btn" onclick={startSession}>Phiên mới</button>
    <button class="btn" onclick={() => navigate('scan')}>Quét thị trường</button>
  </div>
</div>

{#if showSessions}
  <section class="panel" style="margin-bottom:16px">
    <div class="panel__head">
      <h2 class="panel__title">Phiên chat đã lưu</h2>
      <span class="panel__meta">{sessions.length} phiên</span>
    </div>
    {#if sessions.length === 0}
      <div class="empty">Chưa có phiên nào được lưu.</div>
    {:else}
      <div class="stack">
        {#each sessions as item (item.id)}
          <button class="btn btn--ghost" style="justify-content:space-between;width:100%;text-align:left" onclick={() => void loadSession(item.id)}>
            <span>{item.title}</span>
            <span class="faint">{item.messages} tin · {new Date(item.updatedAt).toLocaleString('vi-VN')}</span>
          </button>
        {/each}
      </div>
    {/if}
  </section>
{/if}

<div class="tabs" role="tablist" aria-label="Chế độ chat" style="margin-bottom:12px">
  <button role="tab" aria-selected={mode === 'ask'} class:is-active={mode === 'ask'} onclick={() => setMode('ask')}>ASK · chỉ đọc</button>
  <button role="tab" aria-selected={mode === 'execute'} class:is-active={mode === 'execute'} onclick={() => setMode('execute')}>EXECUTE · thao tác</button>
</div>

<div class="chat">
  <div class="chat__messages" bind:this={scroller}>
    {#each messages as message, messageIndex}
      <div class="msg" class:msg--assistant={message.role === 'assistant'} class:msg--user={message.role === 'user'}>
        <span class="msg__role">
          {message.role === 'assistant' ? 'Copilot' : 'Bạn'}
          {#if message.mode}<span class="chip" style="margin-left:6px">{message.mode.toUpperCase()}</span>{/if}
          {#if message.intent}<span class="faint"> · {message.intent}</span>{/if}
        </span>

        {#if message.steps && message.steps.length > 0}
          <details
            class="chat-trace"
            class:chat-trace--error={message.steps.some((step) => step.kind === 'error' || step.status === 'error')}
            open={message.traceOpen ?? false}
            ontoggle={(event) => setTraceOpen(messageIndex, (event.currentTarget as HTMLDetailsElement).open)}
          >
            <summary class="chat-trace__summary" onclick={() => pinTrace(messageIndex)}>
              <span class="chat-trace__icon">{traceIcon(message)}</span>
              <span class="chat-trace__label">{summarizeTrace(message.steps, message.tools, Boolean(message.streaming))}</span>
              <span class="chat-trace__chevron" aria-hidden="true">▸</span>
            </summary>
            <div class="chat-timeline">
              {#each message.steps as step}
                <div class="chat-step" class:chat-step--error={step.kind === 'error' || step.status === 'error'} class:chat-step--done={step.status === 'done' || step.kind === 'done'}>
                  <span class="chat-step__icon">{stepIcon(step)}</span>
                  <span class="chat-step__label">{step.text}</span>
                  {#if step.ms !== undefined}<span class="faint chat-step__ms">{step.ms}ms</span>{/if}
                  {#if step.status === 'start'}<span class="chat-step__pulse" aria-label="đang chạy"></span>{/if}
                </div>
              {/each}
            </div>
          </details>
        {/if}

        {#if message.text}
          {#if message.role === 'assistant'}
            <div class="md">{@html renderMarkdown(message.text)}</div>
          {:else}
            <span style="white-space:pre-wrap">{message.text}</span>
          {/if}
        {/if}
        {#if message.streaming && !message.text}
          <span class="faint">…</span>
        {/if}
        {#if message.code}<div class="faint" style="margin-top:4px">mã: {message.code}</div>{/if}
        {#if message.citations && message.citations.length > 0}
          <div class="faint" style="margin-top:6px;font-size:var(--fs-small)">
            Nguồn: {message.citations.slice(0, 6).join(' · ')}
          </div>
        {/if}
        {#if message.draft}
          <div class="notice" style="margin-top:10px">
            <div style="font-weight:600;margin-bottom:6px">
              Xác nhận {message.draft.action} · {message.draft.preview.symbol ?? ''}
              {#if message.draft.preview.tier}<span class="chip" style="margin-left:6px">{message.draft.preview.tier}</span>{/if}
            </div>
            <div class="track-legend" style="justify-content:flex-start;gap:16px;flex-wrap:wrap">
              {#if message.draft.preview.side}<span>Hướng <strong>{message.draft.preview.side}</strong></span>{/if}
              {#if message.draft.preview.qty !== undefined}<span>Qty <strong>{message.draft.preview.qty}</strong></span>{/if}
              {#if message.draft.preview.riskPct !== undefined}<span>Risk <strong>{message.draft.preview.riskPct.toFixed(2)}%</strong></span>{/if}
              {#if message.draft.preview.sl !== undefined}<span>SL <strong>{message.draft.preview.sl}</strong></span>{/if}
              {#if message.draft.preview.tp1 !== undefined}<span>TP1 <strong>{message.draft.preview.tp1}</strong></span>{/if}
              {#if message.draft.preview.tp2 !== undefined}<span>TP2 <strong>{message.draft.preview.tp2}</strong></span>{/if}
            </div>
            <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
              <button class="btn btn--primary btn--sm" onclick={() => void confirmDraft(message.draft!.draftId)} disabled={busy}>Xác nhận</button>
              <button class="btn btn--ghost btn--sm" onclick={() => void cancelDraft(message.draft!.draftId)} disabled={busy}>Huỷ</button>
            </div>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <div class="chips">
    {#each suggestions[mode] as suggestion}
      <button class="chip" style="cursor:pointer" onclick={() => void send(suggestion)}>{suggestion}</button>
    {/each}
  </div>

  <form
    class="composer"
    onsubmit={(event) => {
      event.preventDefault();
      void send();
    }}
  >
    <input
      class="input"
      bind:value={draft}
      placeholder={mode === 'ask' ? 'Hỏi kiến thức, dữ liệu, tin tức…' : 'Nhập yêu cầu, /plan, đóng lệnh…'}
      aria-label="Tin nhắn"
    />
    <button class="btn btn--primary" type="submit" disabled={busy}>Gửi</button>
  </form>
</div>
