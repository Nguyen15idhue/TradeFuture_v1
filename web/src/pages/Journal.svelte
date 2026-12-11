<script lang="ts">
  import { onMount } from 'svelte';
  import { api, getControlToken } from '../lib/api';
  import { cachedApi } from '../lib/cache';
  import { onRefresh } from '../lib/refresh';
  import { dateTime, pct } from '../lib/format';
  import type { Navigate } from '../lib/nav';
  import type { AnalyticsResponse, JournalRow, Metrics } from '../lib/types';
  import Icon from '../components/Icon.svelte';

  interface Props {
    navigate: Navigate;
    version: number;
    refId?: string;
  }
  const { navigate, version, refId = '' }: Props = $props();

  const kinds = [
    { id: '', label: 'Tất cả' },
    { id: 'trade_closed', label: 'Lệnh đóng' },
    { id: 'plan_created', label: 'Plan' },
    { id: 'execution_entered', label: 'Khớp lệnh' },
    { id: 'live_entered', label: 'Live enter' },
    { id: 'paper_entered', label: 'Paper enter' },
    { id: 'execution_failed', label: 'Lỗi execution' }
  ];

  let kind = $state('trade_closed');
  let symbol = $state('');
  let rows = $state<JournalRow[]>([]);
  let metrics = $state<Metrics | null>(null);
  let trades = $state(0);
  let loading = $state(true);
  let error = $state('');
  let visible = $state(60);

  $effect(() => {
    version;
    refId;
    void load();
  });

  onMount(() => onRefresh('journal', () => void load()));

  async function load(): Promise<void> {
    loading = true;
    error = '';
    const params = new URLSearchParams({ limit: '200' });
    if (kind) params.set('kind', kind);
    if (symbol.trim()) params.set('symbol', symbol.trim().toUpperCase());
    const [entriesResult, analyticsResult] = await Promise.allSettled([
      cachedApi<{ entries: JournalRow[] }>(`journal:${params.toString()}`, 20_000, `/api/journal?${params.toString()}`),
      cachedApi<AnalyticsResponse>('analytics', 60_000, '/api/analytics')
    ]);
    if (entriesResult.status === 'fulfilled') {
      rows = refId
        ? entriesResult.value.entries.filter((row) => row.refId === refId)
        : entriesResult.value.entries;
    } else error = 'Không đọc được journal. Kiểm tra CONTROL_TOKEN.';
    visible = 60;
    if (analyticsResult.status === 'fulfilled') {
      metrics = analyticsResult.value.metrics;
      trades = analyticsResult.value.trades;
    }
    loading = false;
  }

  function exportUrl(format: 'csv' | 'json'): string {
    const token = getControlToken();
    const params = new URLSearchParams({ format });
    if (token) params.set('token', token);
    return `/api/export?${params.toString()}`;
  }

  function rowSymbol(row: JournalRow): string {
    const direct = row.payload.symbol;
    if (typeof direct === 'string') return direct;
    const plan = row.payload.plan as { symbol?: unknown } | undefined;
    return typeof plan?.symbol === 'string' ? plan.symbol : '—';
  }

  function summary(row: JournalRow): string {
    const payload = row.payload;
    const plan = payload.plan as Record<string, unknown> | undefined;
    if (row.kind === 'trade_closed') {
      return `${String(payload.reason ?? '—')} · R ${Number(payload.r ?? 0).toFixed(2)}`;
    }
    if (plan) {
      const side = Number(plan.side) === 1 ? 'LONG' : 'SHORT';
      const risk = Number(plan.riskPct ?? 0);
      return `${side} · risk ${risk.toFixed(2)}%`;
    }
    if (typeof payload.price === 'number') return `@ ${payload.price}`;
    if (typeof payload.code === 'string') return payload.code;
    return '—';
  }

  const pf = $derived(metrics ? (Number.isFinite(metrics.pf) ? metrics.pf.toFixed(2) : '∞') : '—');
  const shown = $derived(rows.slice(0, visible));
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Nhật ký &amp; hiệu suất</h1>
    <p class="subline">
      {trades} lệnh đã đóng
      <span class="sep">·</span>
      journal append-only
      <span class="sep">·</span>
      {rows.length} bản ghi đang xem
      {#if refId}
        <span class="sep">·</span>
        <span class="chip">plan {refId}</span>
      {/if}
    </p>
  </div>
  <div class="page-head__actions">
    {#if refId}
      <button class="btn btn--ghost btn--sm" onclick={() => navigate('journal', { refId: '' })}>Bỏ lọc plan</button>
    {/if}
    <a class="btn" href={exportUrl('csv')}><Icon name="download" size={15} /> CSV</a>
    <a class="btn" href={exportUrl('json')}><Icon name="download" size={15} /> JSON</a>
  </div>
</div>

{#if metrics}
  <div class="kpi-strip">
    <div class="kpi kpi--lead">
      <span class="kpi__label">Expectancy</span>
      <span class="kpi__value">{metrics.avgR.toFixed(2)}R<span class="kpi__suffix">/ lệnh</span></span>
      <span class="kpi__note">{trades} lệnh · max DD {metrics.maxDD.toFixed(2)}R</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">Win rate</span>
      <span class="kpi__value">{pct(metrics.winRate * 100, 1)}</span>
      <span class="kpi__note">SL rate {pct(metrics.slRate * 100, 1)}</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">Profit factor</span>
      <span class="kpi__value">{pf}</span>
      <span class="kpi__note">gross win / gross loss</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">TP1 hit</span>
      <span class="kpi__value">{pct(metrics.tp1HitRate * 100, 1)}</span>
      <span class="kpi__note">slippage TB {metrics.avgSlippagePct.toFixed(3)}%</span>
    </div>
  </div>
{/if}

<div class="filter-bar">
  <div class="tabs" role="tablist" aria-label="Loại bản ghi">
    {#each kinds as item}
      <button role="tab" aria-selected={kind === item.id} class:is-active={kind === item.id} onclick={() => { kind = item.id; void load(); }}>{item.label}</button>
    {/each}
  </div>
  <span class="spacer"></span>
  <div class="search">
    <Icon name="search" size={15} />
    <input class="input" bind:value={symbol} placeholder="Lọc symbol" aria-label="Lọc symbol" onkeydown={(event) => { if (event.key === 'Enter') void load(); }} />
  </div>
  <button class="btn" onclick={() => void load()}><Icon name="refresh" size={15} /> Lọc</button>
</div>

{#if error}
  <div class="error-line" style="margin-bottom:14px">{error}</div>
{/if}

<section class="panel" style="padding:6px 12px 12px">
  {#if loading}
    {#each Array.from({ length: 6 }) as _}<span class="skeleton skeleton--row" style="display:block"></span>{/each}
  {:else if rows.length === 0}
    <div class="empty" style="margin-top:10px">
      Chưa có bản ghi nào cho bộ lọc này. Trade chỉ vào journal khi monitor đóng lệnh (live) hoặc khi plan/enter được tạo.
    </div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead>
          <tr><th>Thời gian</th><th>Loại</th><th>Symbol</th><th>Ref</th><th>Tóm tắt</th></tr>
        </thead>
        <tbody>
          {#each shown as row (row.id)}
            <tr>
              <td class="dim mono" data-label="Thời gian">{dateTime(row.ts)}</td>
              <td data-label="Loại">{row.kind}</td>
              <td class="symbol" data-label="Symbol">{rowSymbol(row)}</td>
              <td class="mono dim" data-label="Ref">{row.refId ?? '—'}</td>
              <td class="muted" data-label="Tóm tắt">{summary(row)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if rows.length > shown.length}
      <div class="panel__foot" style="display:flex;justify-content:space-between;align-items:center">
        <span class="faint">1–{shown.length} / {rows.length}</span>
        <button class="btn" onclick={() => (visible += 60)}>Hiện thêm 60</button>
      </div>
    {/if}
  {/if}
</section>

<p class="subline" style="margin-top:16px">
  Dữ liệu chỉ để review. Calibration tự tắt cell khi TP1 hit &lt;30% trên ≥30 lệnh — xem
  <button class="btn btn--ghost btn--sm" onclick={() => navigate('ops')}>Vận hành</button>.
</p>
