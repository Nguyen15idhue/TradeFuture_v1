<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from './lib/api';

  type PageId =
    | 'overview'
    | 'symbol'
    | 'ticket'
    | 'positions'
    | 'journal'
    | 'settings'
    | 'copilot'
    | 'ops';

  type Page = { id: PageId; label: string; icon: string };

  const pages: Page[] = [
    { id: 'overview', label: 'Tổng quan', icon: '◈' },
    { id: 'symbol', label: 'Chi tiết symbol', icon: '▤' },
    { id: 'ticket', label: 'Ticket', icon: '▦' },
    { id: 'positions', label: 'Vị thế', icon: '◉' },
    { id: 'journal', label: 'Nhật ký', icon: '✎' },
    { id: 'settings', label: 'Cài đặt', icon: '⚙' },
    { id: 'copilot', label: 'Copilot', icon: '✦' },
    { id: 'ops', label: 'Vận hành', icon: '⌁' }
  ];

  const stats = [
    { label: 'Universe', value: '30' },
    { label: 'Khung', value: '1h / 4h / 8h / 1d' },
    { label: 'Risk mỗi lệnh', value: '1%' },
    { label: 'Trạng thái', value: 'Khởi tạo' }
  ];

  let active = $state<PageId>('overview');
  let health = $state<'loading' | 'ok' | 'down'>('loading');
  let healthText = $state('Đang kiểm tra...');
  let draft = $state('');
  let messages = $state<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: 'Xin chào. Hỏi tôi kèo tốt nhất, phân tích một symbol, hoặc giải thích thị trường.'
    }
  ]);

  const activePage = $derived(pages.find((page) => page.id === active) ?? pages[0]!);

  onMount(() => {
    void (async () => {
      try {
        const data = await api<{ ok: boolean }>('/api/health');
        health = data.ok ? 'ok' : 'down';
        healthText = data.ok ? 'API + DB ổn định' : 'DB chưa sẵn sàng';
      } catch {
        health = 'down';
        healthText = 'Không kết nối API';
      }
    })();
  });

  function send(): void {
    const text = draft.trim();
    if (!text) return;
    messages = [...messages, { role: 'user', text }];
    draft = '';
    messages = [
      ...messages,
      { role: 'assistant', text: 'Chat streaming sẽ được nối ở P4b. Đây là khung UI.' }
    ];
  }
</script>

<svelte:head>
  <title>{activePage.label} · Market Copilot</title>
</svelte:head>

<div class="layout">
  <aside class="sidebar">
    <div class="brand">
      <span class="mark">MC</span>
      <div>
        <strong>Market Copilot</strong>
        <small>demo · v0.1</small>
      </div>
    </div>

    <nav class="nav">
      {#each pages as page (page.id)}
        <button class:active={active === page.id} onclick={() => (active = page.id)}>
          <span class="icon">{page.icon}</span>
          <span>{page.label}</span>
        </button>
      {/each}
    </nav>

    <div class="health {health}">
      <span class="dot"></span>
      {healthText}
    </div>
  </aside>

  <main class="main">
    <header class="topbar">
      <div>
        <h1>{activePage.label}</h1>
        <p>Dữ liệu demo · UTC · không phải lời khuyên đầu tư</p>
      </div>
      <span class="tag">Svelte 5 + Vite</span>
    </header>

    {#if active === 'overview'}
      <section class="grid">
        {#each stats as item}
          <article class="card">
            <span>{item.label}</span>
            <strong>{item.value}</strong>
          </article>
        {/each}
      </section>

      <section class="panel">
        <h2>Bắt đầu</h2>
        <p>
          API health: <code>/api/health</code>. Watchlist, classifier 4 khung và Copilot sẽ được nối ở
          các phase tiếp theo trong <code>docs/task.md</code>.
        </p>
      </section>
    {:else if active === 'copilot'}
      <section class="chat">
        <div class="messages">
          {#each messages as message}
            <div class="message {message.role}">{message.text}</div>
          {/each}
        </div>

        <form
          class="composer"
          onsubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <input bind:value={draft} placeholder="Hỏi: kèo tốt nhất bây giờ?" aria-label="Tin nhắn" />
          <button type="submit">Gửi</button>
        </form>
      </section>
    {:else}
      <section class="panel">
        <h2>{activePage.label}</h2>
        <p>Trang này sẽ được triển khai ở phase tương ứng. Xem <code>docs/task.md</code>.</p>
      </section>
    {/if}
  </main>
</div>
