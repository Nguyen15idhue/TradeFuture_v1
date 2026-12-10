<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import type { Navigate } from '../lib/nav';

  interface Props {
    navigate: Navigate;
  }
  const { navigate }: Props = $props();

  type Mode = 'ask' | 'execute';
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
  interface Message {
    role: 'user' | 'assistant';
    text: string;
    mode?: Mode;
    intent?: string;
    citations?: string[];
    draft?: DraftCard;
    code?: string;
  }
  interface ChatResponse {
    mode: Mode;
    intent?: string;
    answer?: string;
    reply?: string;
    citations?: string[];
    action?: string;
    draftId?: string;
    preview?: DraftPreview;
    ok?: boolean;
    code?: string;
  }

  const suggestions: Record<Mode, string[]> = {
    ask: [
      '7 gate là gì?',
      'Lệnh tốt nhất giữ 12h?',
      'Tin gì đang tác động BTC?',
      'BNB có đủ tốt để vào không?'
    ],
    execute: [
      '/plan BTCUSDT 12 long',
      'Đóng lệnh BNBUSDT',
      'Đã mấy lệnh, lời lỗ?',
      '/scout --hours=12'
    ]
  };

  let mode = $state<Mode>('ask');
  let draft = $state('');
  let busy = $state(false);
  let messages = $state<Message[]>([
    {
      role: 'assistant',
      mode: 'ask',
      text: 'ASK chỉ đọc: kiến thức hệ thống, dữ liệu thị trường, tin tức có nguồn. Chuyển sang EXECUTE để thao tác lệnh (vẫn cần xác nhận 2 bước).'
    }
  ]);

  onMount(() => {
    const stored = localStorage.getItem('copilot.chatMode');
    if (stored === 'execute') mode = 'execute';
  });

  function setMode(next: Mode): void {
    mode = next;
    try { localStorage.setItem('copilot.chatMode', next); } catch { /* storage unavailable */ }
  }

  async function send(text = draft): Promise<void> {
    const value = text.trim();
    if (!value || busy) return;
    draft = '';
    messages = [...messages, { role: 'user', text: value }];
    busy = true;
    try {
      const response = await api<ChatResponse>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ mode, message: value })
      });
      messages = [...messages, {
        role: 'assistant',
        mode: response.mode ?? mode,
        intent: response.intent,
        text: response.answer ?? response.reply ?? '—',
        citations: response.citations ?? [],
        code: response.ok === false ? response.code : undefined,
        draft: response.draftId ? {
          draftId: response.draftId,
          action: response.action ?? 'execute',
          preview: response.preview ?? {}
        } : undefined
      }];
    } catch (error) {
      messages = [...messages, { role: 'assistant', mode, text: `Lỗi API: ${String(error)}` }];
    } finally {
      busy = false;
    }
  }

  async function confirmDraft(draftId: string): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const response = await api<ChatResponse>('/api/chat/confirm', {
        method: 'POST',
        body: JSON.stringify({ draftId })
      });
      messages = messages.map((message) => message.draft?.draftId === draftId
        ? { ...message, draft: undefined }
        : message);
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
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Copilot</h1>
    <p class="subline">ASK đọc · EXECUTE cần xác nhận 2 bước · không auto-trade</p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => navigate('scan')}>Quét thị trường</button>
  </div>
</div>

<div class="tabs" role="tablist" aria-label="Chế độ chat" style="margin-bottom:12px">
  <button role="tab" aria-selected={mode === 'ask'} class:is-active={mode === 'ask'} onclick={() => setMode('ask')}>ASK · chỉ đọc</button>
  <button role="tab" aria-selected={mode === 'execute'} class:is-active={mode === 'execute'} onclick={() => setMode('execute')}>EXECUTE · thao tác</button>
</div>

<div class="chat">
  <div class="chat__messages">
    {#each messages as message}
      <div class="msg" class:msg--assistant={message.role === 'assistant'} class:msg--user={message.role === 'user'}>
        <span class="msg__role">
          {message.role === 'assistant' ? 'Copilot' : 'Bạn'}
          {#if message.mode}<span class="chip" style="margin-left:6px">{message.mode.toUpperCase()}</span>{/if}
          {#if message.intent}<span class="faint"> · {message.intent}</span>{/if}
        </span>
        <span style="white-space:pre-wrap">{message.text}</span>
        {#if message.code}<div class="faint" style="margin-top:4px">mã: {message.code}</div>{/if}
        {#if message.citations && message.citations.length > 0}
          <div class="faint" style="margin-top:6px;font-size:var(--fs-small)">
            Nguồn: {message.citations.slice(0, 5).join(' · ')}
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
    {#if busy}
      <div class="msg msg--assistant"><span class="msg__role">Copilot</span>Đang xử lý…</div>
    {/if}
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
      placeholder={mode === 'ask' ? 'Hỏi kiến thức, dữ liệu, tin tức…' : 'Nhập /plan, đóng lệnh, hoặc câu hỏi hệ thống…'}
      aria-label="Tin nhắn"
    />
    <button class="btn btn--primary" type="submit" disabled={busy}>Gửi</button>
  </form>
</div>
