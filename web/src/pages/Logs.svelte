<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import type { LogRow, LogsResponse } from '../lib/types';
  import Icon from '../components/Icon.svelte';

  let entries = $state<LogRow[]>([]);
  let level = $state('');
  let query = $state('');
  let auto = $state(true);
  let loading = $state(true);
  let error = $state('');
  let at = $state(0);

  function time(ts: number): string {
    return new Date(ts).toLocaleString('vi-VN', {
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  }

  async function load(): Promise<void> {
    error = '';
    const params = new URLSearchParams({ limit: '500' });
    if (level) params.set('level', level);
    if (query.trim()) params.set('q', query.trim());
    try {
      const response = await api<LogsResponse>(`/api/logs?${params.toString()}`);
      entries = response.entries ?? [];
      at = response.at;
    } catch (err) {
      error = `Không đọc được log: ${String(err)}`;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
    const timer = setInterval(() => { if (auto) void load(); }, 3_000);
    return () => clearInterval(timer);
  });

  function levelClass(value: string): string {
    if (value === 'error') return 'chip chip--bad';
    if (value === 'warn') return 'chip chip--warn';
    if (value === 'debug') return 'chip';
    return 'chip chip--ok';
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Log hệ thống</h1>
    <p class="subline">
      {entries.length} dòng gần nhất
      <span class="sep">·</span>
      log trong bộ nhớ tiến trình (tối đa 2.000 dòng)
      {#if at}<span class="sep">·</span> cập nhật {time(at)}{/if}
    </p>
  </div>
  <div class="page-head__actions">
    <label class="chip" style="cursor:pointer;display:flex;align-items:center;gap:6px">
      <input type="checkbox" bind:checked={auto} /> Tự làm mới
    </label>
    <button class="btn" onclick={() => void load()}><Icon name="refresh" size={15} /> Làm mới</button>
  </div>
</div>

<div class="filter-bar">
  <div class="tabs" role="tablist" aria-label="Mức log">
    {#each [['', 'Tất cả'], ['debug', 'Debug'], ['info', 'Info'], ['warn', 'Warn'], ['error', 'Error']] as [value, label]}
      <button
        role="tab"
        aria-selected={level === value}
        class:is-active={level === value}
        onclick={() => { level = value; void load(); }}
      >{label}</button>
    {/each}
  </div>
  <span class="spacer"></span>
  <div class="search">
    <Icon name="search" size={15} />
    <input
      class="input"
      bind:value={query}
      placeholder="Tìm message hoặc field"
      aria-label="Tìm log"
      onkeydown={(event) => { if (event.key === 'Enter') void load(); }}
    />
  </div>
  <button class="btn" onclick={() => void load()}>Lọc</button>
</div>

{#if error}
  <div class="error-line" style="margin-bottom:14px">{error}</div>
{/if}

<section class="panel" style="padding:6px 12px 12px">
  {#if loading && entries.length === 0}
    {#each Array.from({ length: 8 }) as _}<span class="skeleton skeleton--row" style="display:block"></span>{/each}
  {:else if entries.length === 0}
    <div class="empty" style="margin-top:10px">Chưa có log nào khớp bộ lọc.</div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead>
          <tr><th>Thời gian</th><th>Mức</th><th>Message</th><th>Fields</th></tr>
        </thead>
        <tbody>
          {#each entries as row (row.ts + row.msg + JSON.stringify(row.fields).slice(0, 24))}
            <tr>
              <td class="dim mono" data-label="Thời gian">{time(row.ts)}</td>
              <td data-label="Mức"><span class={levelClass(row.level)}>{row.level}</span></td>
              <td data-label="Message"><span class="mono">{row.msg}</span></td>
              <td class="muted" data-label="Fields">
                <details>
                  <summary class="mono dim" style="cursor:pointer">{JSON.stringify(row.fields).slice(0, 140)}</summary>
                  <pre class="mono" style="white-space:pre-wrap;margin:6px 0 0;font-size:12px">{JSON.stringify(row.fields, null, 2)}</pre>
                </details>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>
