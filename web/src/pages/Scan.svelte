<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import { onRefresh } from '../lib/refresh';
  import { subscribeStream, type ScanView } from '../lib/stream';
  import { compact, money, pct, signedPct } from '../lib/format';
  import Freshness from '../components/Freshness.svelte';
  import type { Navigate } from '../lib/nav';
  import type { ScanResponse, ScanRow } from '../lib/types';
  import Icon from '../components/Icon.svelte';
  import Meter from '../components/Meter.svelte';

  interface Props {
    navigate: Navigate;
    version: number;
  }
  const { navigate, version }: Props = $props();

  type SortKey = 'symbol' | 'price' | 'changePct' | 'qv24h' | 'pass' | 'stopPct' | 'feeR';

  let rows = $state<ScanRow[]>([]);
  let scanned = $state(0);
  let universeTotal = $state(0);
  let at = $state(0);
  let loading = $state(true);
  let error = $state('');
  let query = $state('');
  let assetClass = $state<'all' | 'crypto' | 'tradfi'>('all');
  let side = $state<'all' | 'LONG' | 'SHORT'>('all');
  let strongOnly = $state(false);
  let sortKey = $state<SortKey>('pass');
  let sortDir = $state<1 | -1>(-1);
  let visible = $state(80);
  let hours = $state(8);
  let progress = $state<ScanView | null>(null);
  let scanEnv = $state('');
  let minQuoteVolume = $state(0);
  let universeNote = $state('');

  const running = $derived(progress?.phase === 'running');
  const scanPct = $derived(progress && progress.total > 0 ? Math.min(100, Math.round((progress.scanned / progress.total) * 100)) : 0);
  const etaSec = $derived(progress?.etaMs ? Math.max(0, Math.ceil(progress.etaMs / 1000)) : null);

  $effect(() => {
    version;
    hours;
    void load(false);
  });

  onMount(() => {
    const offRefresh = onRefresh('scan', () => void load(false));
    const offStream = subscribeStream((message) => {
      if (message.type !== 'scan') return;
      const next = message.data as ScanView;
      progress = next;
      if (next.phase === 'done' && next.hours === hours) void load(false);
    });
    return () => { offRefresh(); offStream(); };
  });

  const filtered = $derived.by(() => {
    const text = query.trim().toUpperCase();
    const list = rows.filter((row) =>
      (!text || row.symbol.includes(text))
      && (assetClass === 'all' || row.class === assetClass)
      && (side === 'all' || row.side === side)
      && (!strongOnly || row.pass >= 6)
    );
    return [...list].sort((a, b) => {
      const left = a[sortKey] ?? -Infinity;
      const right = b[sortKey] ?? -Infinity;
      if (typeof left === 'string' || typeof right === 'string') {
        return String(a[sortKey]).localeCompare(String(b[sortKey])) * sortDir;
      }
      return (Number(left) - Number(right)) * sortDir;
    });
  });

  const strongCount = $derived(rows.filter((row) => row.pass >= 6).length);
  const shown = $derived(filtered.slice(0, visible));

  async function load(refresh: boolean): Promise<void> {
    loading = true;
    error = '';
    try {
      // The endpoint answers immediately from cache (or empty while the first
      // sweep runs) and pushes progress over SSE; it never blocks the page.
      const result = await api<ScanResponse>(`/api/scan?limit=1000&rows=300&hours=${hours}${refresh ? '&refresh=1' : ''}`);
      rows = result.data?.rows ?? [];
      scanned = result.data?.scanned ?? 0;
      universeTotal = result.data?.universe?.total ?? result.data?.total ?? scanned;
      scanEnv = result.data?.scanEnv ?? '';
      minQuoteVolume = result.data?.minQuoteVolume ?? 0;
      universeNote = result.data?.note ?? '';
      at = result.data?.asOf ?? 0;
      if (result.data?.progress) progress = result.data.progress;
      if (result.data?.error) error = result.data.error;
      visible = 80;
    } catch (err) {
      error = `Không quét được universe: ${String(err)}`;
    } finally {
      loading = false;
    }
  }

  function sortBy(key: SortKey): void {
    if (sortKey === key) sortDir = sortDir === 1 ? -1 : 1;
    else {
      sortKey = key;
      sortDir = key === 'symbol' ? 1 : -1;
    }
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Quét thị trường</h1>
    <p class="subline">
      Universe {scanEnv === 'prod' ? 'data (prod)' : scanEnv || 'data'} <span class="mono">{universeTotal}</span> symbol
      {#if minQuoteVolume}
        <span class="sep">·</span>
        ngưỡng ≥<span class="mono">{Math.round(minQuoteVolume / 1_000_000)}M</span>
      {/if}
      <span class="sep">·</span>
      quét <span class="mono">{scanned}</span>
      <span class="sep">·</span>
      {hours}h
      <span class="sep">·</span>
      {strongCount} đạt ≥6/7
      {#if running}
        <span class="sep">·</span>
        <span class="mono">{progress?.scanned ?? 0}/{progress?.total || '…'}</span> đang quét
      {/if}
      {#if at}<span class="sep">·</span> <Freshness asOf={at} label="quét" />{/if}
    </p>
    {#if universeNote}
      <p class="faint" style="margin-top:4px;font-size:var(--fs-small)">{universeNote}</p>
    {/if}
  </div>
  <div class="page-head__actions">
    <button class="btn btn--primary" onclick={() => void load(true)} disabled={loading || running}>
      <Icon name="refresh" size={15} /> {running ? 'Đang quét…' : 'Quét lại'}
    </button>
  </div>
</div>

<div class="filter-bar">
  <div class="search">
    <Icon name="search" size={15} />
    <input class="input" bind:value={query} placeholder="Tìm symbol" aria-label="Tìm symbol" />
  </div>
  <div class="tabs" role="tablist" aria-label="Lọc lớp tài sản">
    {#each [{ id: 'all', label: 'Tất cả' }, { id: 'crypto', label: 'Crypto' }, { id: 'tradfi', label: 'TradFi' }] as tab}
      <button role="tab" aria-selected={assetClass === tab.id} class:is-active={assetClass === tab.id} onclick={() => (assetClass = tab.id as typeof assetClass)}>{tab.label}</button>
    {/each}
  </div>
  <div class="tabs" role="tablist" aria-label="Lọc hướng">
    {#each [{ id: 'all', label: 'Mọi hướng' }, { id: 'LONG', label: 'Long' }, { id: 'SHORT', label: 'Short' }] as tab}
      <button role="tab" aria-selected={side === tab.id} class:is-active={side === tab.id} onclick={() => (side = tab.id as typeof side)}>{tab.label}</button>
    {/each}
  </div>
  <div class="tabs" role="tablist" aria-label="Horizon">
    {#each [4, 8, 12, 24] as h}
      <button role="tab" aria-selected={hours === h} class:is-active={hours === h} onclick={() => (hours = h)}>{h}h</button>
    {/each}
  </div>
  <label class="chip" style="cursor:pointer">
    <input type="checkbox" bind:checked={strongOnly} style="accent-color:var(--accent)" />
    Chỉ ≥6/7
  </label>
</div>

<p class="count-line">
  Hiển thị <strong>{shown.length}</strong> / {filtered.length} symbol{filtered.length !== rows.length ? ` (lọc từ ${rows.length})` : ''}
  {#if loading && rows.length === 0 && !running}<span class="faint"> · đang tải kết quả quét</span>{/if}
</p>
<p class="help" style="margin:-6px 0 12px">
  Điểm gate là pre-filter nhanh. Plan thật vẫn có thể NO_TRADE vì reach, spread hoặc depth — bấm “Mở” để đánh giá.
</p>

{#if error}
  <div class="error-line" style="margin-bottom:14px">{error}</div>
{/if}

{#if running && progress}
  <section class="panel" style="padding:12px;margin-bottom:14px">
    <div class="panel__head" style="margin-bottom:8px">
      <h2 class="panel__title">Đang quét {progress.hours}h · {progress.scanned}/{progress.total || '…'}</h2>
      <span class="panel__meta mono">
        {scanPct}%{#if progress.ratePerSec > 0} · {progress.ratePerSec}/s{/if}{#if etaSec !== null} · còn ~{etaSec}s{/if}{#if progress.failed > 0} · {progress.failed} lỗi{/if}
      </span>
    </div>
    <div class="track" role="progressbar" aria-valuenow={scanPct} aria-valuemin="0" aria-valuemax="100">
      <div class="track__fill" style={`width:${scanPct}%`}></div>
    </div>
    <p class="help mono" style="margin:8px 0 0;min-height:18px">
      {progress.lastBatch.length
        ? progress.lastBatch.map((row) => `${row.symbol} ${row.pass}/7`).join(' · ')
        : 'đang lấy nến…'}
    </p>
  </section>
{/if}

<section class="panel" style="padding:6px 12px 12px">
  {#if loading && rows.length === 0}
    {#each Array.from({ length: 8 }) as _}
      <span class="skeleton skeleton--row" style="display:block"></span>
    {/each}
  {:else if filtered.length === 0}
    {#if running}
      <div class="empty" style="margin-top:10px">
        Đang quét {progress?.scanned ?? 0}/{progress?.total || '…'} symbol — kết quả sẽ hiện khi lượt quét xong.
      </div>
    {:else}
      <div class="empty" style="margin-top:10px">
        Không có symbol khớp bộ lọc. Bỏ lọc “Chỉ ≥6/7” hoặc đổi hướng.
      </div>
    {/if}
  {:else}
    <div class="desktop-only">
      <div class="table-wrap">
      <table class="table table--sticky table--responsive">
        <thead>
          <tr>
            <th><button onclick={() => sortBy('symbol')}>Symbol</button></th>
            <th>Lớp</th>
            <th class="num"><button onclick={() => sortBy('price')}>Giá</button></th>
            <th class="num"><button onclick={() => sortBy('changePct')}>24h</button></th>
            <th class="num"><button onclick={() => sortBy('qv24h')}>Volume 24h</button></th>
            <th>Hướng</th>
            <th><button onclick={() => sortBy('pass')}>Gate</button></th>
            <th class="num"><button onclick={() => sortBy('stopPct')}>Stop</button></th>
            <th class="num"><button onclick={() => sortBy('feeR')}>FeeR</button></th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {#each shown as row (row.symbol)}
            <tr class="is-clickable" onclick={() => navigate('symbol', { symbol: row.symbol, side: row.side === 'SHORT' ? -1 : 1 })}>
              <td class="symbol">{row.symbol}</td>
              <td class="dim" data-label="Lớp">{row.class === 'tradfi' ? 'TradFi' : 'Crypto'}</td>
              <td class="num" data-label="Giá">{money(row.price, 4)}</td>
              <td class="num" data-label="24h" class:pos={row.changePct > 0} class:neg={row.changePct < 0}>{signedPct(row.changePct)}</td>
              <td class="num" data-label="Volume 24h">{compact(row.qv24h)}</td>
              <td data-label="Hướng">
                {#if row.side === 'NONE'}
                  <span class="faint">—</span>
                {:else}
                  <span class="chip" class:chip--long={row.side === 'LONG'} class:chip--short={row.side === 'SHORT'}>{row.side}</span>
                {/if}
              </td>
              <td data-label="Gate"><Meter pass={row.pass} fails={row.fails} /></td>
              <td class="num" data-label="Stop">{row.stopPct === null ? '—' : pct(row.stopPct, 2)}</td>
              <td class="num" data-label="FeeR" class:neg={(row.feeR ?? 0) > 0.25}>{row.feeR === null ? '—' : row.feeR.toFixed(3)}</td>
              <td class="num" data-label="Hành động">
                <button class="btn btn--sm" onclick={(event) => { event.stopPropagation(); navigate('symbol', { symbol: row.symbol, side: row.side === 'SHORT' ? -1 : 1 }); }}>Mở</button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      </div>
    </div>
    <div class="mobile-only">
      {#each shown as row (row.symbol)}
        <button class="mobile-row" onclick={() => navigate('symbol', { symbol: row.symbol, side: row.side === 'SHORT' ? -1 : 1 })}>
          <div class="mobile-row__top">
            <span class="symbol">{row.symbol}</span>
            <span class="mobile-row__num">{money(row.price, 4)}</span>
          </div>
          <div class="mobile-row__mid">
            <span>{row.class === 'tradfi' ? 'TradFi' : 'Crypto'}</span>
            <span class="sep">·</span>
            <span class:pos={row.changePct > 0} class:neg={row.changePct < 0}>{signedPct(row.changePct)}</span>
            <span class="sep">·</span>
            <span>{compact(row.qv24h)}</span>
            {#if row.side !== 'NONE'}
              <span class="chip" class:chip--long={row.side === 'LONG'} class:chip--short={row.side === 'SHORT'}>{row.side}</span>
            {/if}
            <Meter pass={row.pass} fails={row.fails} />
          </div>
        </button>
      {/each}
    </div>
    {#if filtered.length > shown.length}
      <div class="panel__foot" style="display:flex;justify-content:space-between;align-items:center">
        <span class="faint">1–{shown.length} / {filtered.length}</span>
        <button class="btn" onclick={() => (visible += 80)}>Hiện thêm 80</button>
      </div>
    {/if}
  {/if}
</section>
