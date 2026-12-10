<script lang="ts">
  import { api } from '../lib/api';
  import type { Navigate } from '../lib/nav';

  interface Props {
    navigate: Navigate;
  }
  const { navigate }: Props = $props();

  const suggestions = ['/help', '/allsymbol', '/onesymbol BTCUSDT 8', '/plan BTCUSDT 8 long', '/status', '/risk', '/close BTCUSDT'];

  let draft = $state('');
  let busy = $state(false);
  let messages = $state<Array<{ role: 'user' | 'assistant'; text: string }>>([
    { role: 'assistant', text: 'Gõ command để quét, đánh giá plan, xem vị thế. Chat không nhận câu lệnh tự do — dùng /help để xem danh sách.' }
  ]);

  async function send(text = draft): Promise<void> {
    const value = text.trim();
    if (!value || busy) return;
    draft = '';
    messages = [...messages, { role: 'user', text: value }];
    if (!value.startsWith('/')) {
      messages = [...messages, {
        role: 'assistant',
        text: 'Chat chỉ nhận command, không đặt lệnh bằng câu tự do.\nGõ /help để xem danh sách. Ví dụ: /onesymbol BTCUSDT 8, /plan BTCUSDT 8 long, /risk.'
      }];
      return;
    }
    busy = true;
    try {
      const response = await api<{ ok: boolean; reply: string; code?: string }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ message: value })
      });
      messages = [...messages, { role: 'assistant', text: response.reply }];
    } catch (error) {
      messages = [...messages, { role: 'assistant', text: `Lỗi API: ${String(error)}` }];
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Copilot</h1>
    <p class="subline">Command router · không auto-trade · mọi lệnh cần xác nhận ở Ticket</p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => navigate('scan')}>Quét thị trường</button>
  </div>
</div>

<div class="chat">
  <div class="chat__messages">
    {#each messages as message}
      <div class="msg" class:msg--assistant={message.role === 'assistant'} class:msg--user={message.role === 'user'}>
        <span class="msg__role">{message.role === 'assistant' ? 'Copilot' : 'Bạn'}</span>
        {message.text}
      </div>
    {/each}
    {#if busy}
      <div class="msg msg--assistant"><span class="msg__role">Copilot</span>Đang xử lý…</div>
    {/if}
  </div>

  <div class="chips">
    {#each suggestions as suggestion}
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
    <input class="input" bind:value={draft} placeholder="/help hoặc /onesymbol BTCUSDT 8" aria-label="Tin nhắn" />
    <button class="btn btn--primary" type="submit" disabled={busy}>Gửi</button>
  </form>
</div>
