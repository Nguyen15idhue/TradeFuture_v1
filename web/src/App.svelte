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

  type UniverseCounts = { crypto: number; tradfi: number; total: number };
  type UniverseResponse = {
    data: { counts: UniverseCounts };
    exec: { counts: UniverseCounts };
    diff: { missingInExec: string[]; missingInData: string[]; filterChanged: string[]; contractTypeChanged: string[] };
  };

  let active = $state<PageId>('overview');
  let health = $state<'loading' | 'ok' | 'down'>('loading');
  let healthText = $state('Đang kiểm tra...');
  let universe = $state<UniverseResponse | null>(null);

  const stats = $derived([
    { label: 'Universe exec', value: universe ? String(universe.exec.counts.total) : '—' },
    { label: 'Universe data', value: universe ? String(universe.data.counts.total) : '—' },
    { label: 'Risk mỗi lệnh', value: 'động 0.15–1%' },
    { label: 'Trạng thái', value: health === 'ok' ? 'Sẵn sàng' : health === 'down' ? 'Lỗi' : 'Đang kiểm tra' }
  ]);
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
      const [healthResult, universeResult] = await Promise.allSettled([
        api<{ ok: boolean }>('/api/health'),
        api<UniverseResponse>('/api/universe?env=both&limit=1')
      ]);
      if (healthResult.status === 'fulfilled') {
        health = healthResult.value.ok ? 'ok' : 'down';
        healthText = healthResult.value.ok ? 'API + DB ổn định' : 'DB chưa sẵn sàng';
      } else {
        health = 'down';
        healthText = 'Không kết nối API';
      }
      if (universeResult.status === 'fulfilled') universe = universeResult.value;
    })();
  });

  async function send(): Promise<void> {
    const text = draft.trim();
    if (!text) return;
    messages = [...messages, { role: 'user', text }];
    draft = '';
    try {
      const response = await api<{ ok: boolean; reply: string; code?: string }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ message: text })
      });
      messages = [...messages, { role: 'assistant', text: response.reply }];
    } catch (error) {
      messages = [...messages, { role: 'assistant', text: `Lỗi API: ${String(error)}` }];
    }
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
          API health: <code>/api/health</code>. Universe lấy từ exchangeInfo của môi trường thực thi
          (demo/live tách biệt); kế hoạch hiện hành ở <code>docs/plan_v2.md</code> và
          <code>docs/task_v2.md</code>.
        </p>
      </section>

      {#if universe}
        <section class="panel">
          <h2>Universe</h2>
          <p>
            Exec: <strong>{universe.exec.counts.total}</strong> symbol
            ({universe.exec.counts.crypto} crypto / {universe.exec.counts.tradfi} tradfi)
          </p>
          <p>
            Data: <strong>{universe.data.counts.total}</strong> symbol
            ({universe.data.counts.crypto} crypto / {universe.data.counts.tradfi} tradfi)
          </p>
          <p>
            Diff: thiếu ở exec {universe.diff.missingInExec.length} · thiếu ở data
            {universe.diff.missingInData.length} · filter đổi {universe.diff.filterChanged.length}
          </p>
        </section>
      {/if}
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
            void send();
          }}
        >
          <input bind:value={draft} placeholder="/help hoặc /onesymbol BTCUSDT 8" aria-label="Tin nhắn" />
          <button type="submit">Gửi</button>
        </form>
      </section>
    {:else}
      <section class="panel">
        <h2>{activePage.label}</h2>
        <p>Trang này sẽ được triển khai ở phase tương ứng. Xem <code>docs/task_v2.md</code>.</p>
      </section>
    {/if}
  </main>
</div>
