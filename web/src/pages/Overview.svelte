<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import { cachedApi } from '../lib/cache';
  import { invalidate, onRefresh } from '../lib/refresh';
  import { subscribeStream, type ScanView } from '../lib/stream';
  import { money, pct, signedPct } from '../lib/format';
  import Freshness from '../components/Freshness.svelte';
  import type { Navigate } from '../lib/nav';
  import type {
    AlertRow,
    AlertsResponse,
    AnalyticsResponse,
    HealthResponse,
    RiskResponse,
    ScanResponse,
    ScanRow,
    StatusResponse,
    UniverseResponse
  } from '../lib/types';
  import Icon from '../components/Icon.svelte';
  import Meter from '../components/Meter.svelte';
  import AlertsList from '../components/AlertsList.svelte';

  interface Props {
    navigate: Navigate;
    version: number;
  }
  const { navigate, version }: Props = $props();

  let health = $state<HealthResponse | null>(null);
  let universe = $state<UniverseResponse | null>(null);
  let risk = $state<RiskResponse['data'] | null>(null);
  let scan = $state<ScanResponse['data'] | null>(null);
  let alerts = $state<AlertRow[]>([]);
  let status = $state<StatusResponse | null>(null);
  let analytics = $state<AnalyticsResponse | null>(null);
  let loading = $state(true);
  let scanning = $state(true);
  let error = $state('');
  let scanProgress = $state<ScanView | null>(null);

  const usedPct = $derived(risk?.usedRiskPct ?? 0);
  const remainingPct = $derived(risk?.remainingRiskPct ?? 3);
  const openPositions = $derived(status?.data?.positions.length ?? 0);
  const openPlans = $derived(risk?.plans ?? []);
  const pendingAlerts = $derived(alerts.filter((alert) => !alert.ackAt).length);
  const strongRows = $derived((scan?.rows ?? []).filter((row) => row.pass >= 6).slice(0, 6));
  const scanRunning = $derived(scanProgress?.phase === 'running');
  const scanPct = $derived(
    scanProgress && scanProgress.total > 0 ? Math.min(100, Math.round((scanProgress.scanned / scanProgress.total) * 100)) : 0
  );
  const scanEta = $derived(scanProgress?.etaMs ? Math.max(0, Math.ceil(scanProgress.etaMs / 1000)) : null);

  $effect(() => {
    version;
    void load();
  });

  onMount(() => {
    const offOverview = onRefresh('overview', () => void load());
    const offScan = onRefresh('scan', () => void loadScan());
    const offStream = subscribeStream((message) => {
      if (message.type !== 'scan') return;
      const next = message.data as ScanView;
      scanProgress = next;
      if (next.phase === 'done') void loadScan();
    });
    return () => { offOverview(); offScan(); offStream(); };
  });

  async function load(): Promise<void> {
    loading = true;
    error = '';
    const [healthResult, universeResult, riskResult, alertsResult, statusResult, analyticsResult] = await Promise.allSettled([
      cachedApi<HealthResponse>('overview:health', 15_000, '/api/health'),
      cachedApi<UniverseResponse>('overview:universe', 60_000, '/api/universe?env=both&limit=1'),
      cachedApi<RiskResponse>('risk', 10_000, '/api/risk'),
      cachedApi<AlertsResponse>('alerts:8', 10_000, '/api/alerts?limit=8'),
      cachedApi<StatusResponse>('status', 5_000, '/api/status'),
      cachedApi<AnalyticsResponse>('analytics', 60_000, '/api/analytics')
    ]);
    if (healthResult.status === 'fulfilled') health = healthResult.value;
    if (universeResult.status === 'fulfilled') universe = universeResult.value;
    if (riskResult.status === 'fulfilled') risk = riskResult.value.data ?? null;
    else error = 'Không đọc được hạn mức risk.';
    if (alertsResult.status === 'fulfilled') alerts = alertsResult.value.alerts;
    if (statusResult.status === 'fulfilled') status = statusResult.value;
    if (analyticsResult.status === 'fulfilled') analytics = analyticsResult.value;
    loading = false;
    void loadScan();
  }

  async function loadScan(): Promise<void> {
    scanning = true;
    try {
      const result = await api<ScanResponse>('/api/scan?limit=1000&rows=300');
      scan = result.data ?? null;
      if (result.data?.progress) scanProgress = result.data.progress;
    } catch {
      scan = null;
    } finally {
      scanning = false;
    }
  }

  async function ack(id: number): Promise<void> {
    await api(`/api/alerts/${id}/ack`, { method: 'POST' }).catch(() => null);
    const result = await api<AlertsResponse>('/api/alerts?limit=8').catch(() => null);
    if (result) alerts = result.alerts;
    invalidate('ops');
  }

  function planFor(row: ScanRow): void {
    navigate('symbol', { symbol: row.symbol, side: row.side === 'SHORT' ? -1 : 1 });
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Tổng quan</h1>
    <p class="subline">
      {#if health}
        {health.dataEnv} → {health.execEnv}
        <span class="sep">·</span>
        DB {health.db}
      {:else}
        Đang kết nối API
      {/if}
      <span class="sep">·</span>
      <Freshness asOf={scan?.asOf ?? health?.ts ?? null} label="cập nhật" />
    </p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => void load()}>
      <Icon name="refresh" size={15} /> Làm mới
    </button>
    <button class="btn btn--primary" onclick={() => navigate('scan')}>Quét thị trường</button>
  </div>
</div>

{#if error}
  <div class="error-line" style="margin-bottom:16px">{error}</div>
{/if}

<div class="kpi-strip">
  <div class="kpi kpi--lead">
    <span class="kpi__label">Risk đang dùng</span>
    <span class="kpi__value">{usedPct.toFixed(2)}%<span class="kpi__suffix">/ 3%</span></span>
    <span class="kpi__note">còn {remainingPct.toFixed(2)}% cho lệnh mới</span>
  </div>
  <div class="kpi">
    <span class="kpi__label">Equity demo</span>
    <span class="kpi__value">{money(risk?.equity ?? 4855, 0)}</span>
    <span class="kpi__note">cơ sở tính size</span>
  </div>
  <div class="kpi">
    <span class="kpi__label">Vị thế mở</span>
    <span class="kpi__value">{openPositions}</span>
    <span class="kpi__note">{openPlans.length} plan đang mở</span>
  </div>
  <div class="kpi">
    <span class="kpi__label">Alert chờ xử lý</span>
    <span class="kpi__value">{pendingAlerts}</span>
    <span class="kpi__note">{alerts.length} alert gần nhất</span>
  </div>
</div>

<div class="grid-2">
  <div class="stack">
    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Hạn mức rủi ro</h2>
        <span class="panel__meta">{openPlans.length}/4 vị thế</span>
      </div>
      <div class="track" role="img" aria-label={`Đã dùng ${usedPct.toFixed(2)} trên 3 phần trăm risk`}>
        <div class="track__fill" style={`width:${Math.min(100, (usedPct / 3) * 100)}%`}></div>
        <span class="track__cap"></span>
      </div>
      <div class="track-legend">
        <span><i class="swatch swatch--used"></i>Đã dùng <strong>{usedPct.toFixed(2)}%</strong></span>
        <span><i class="swatch swatch--left"></i>Còn lại <strong>{remainingPct.toFixed(2)}%</strong></span>
      </div>
      <div class="slot-row">
        {#each Array.from({ length: 4 }, (_, index) => openPlans[index]) as plan, index}
          {#if plan}
            <div class="slot">
              <span class="slot__label">Slot {index + 1} · {plan.side === 1 ? 'LONG' : 'SHORT'}</span>
              <span class="slot__value">{plan.symbol}</span>
              <span class="slot__label">{pct(plan.riskPct, 2)} risk · {plan.status.replace('ENTERED_', '')}</span>
            </div>
          {:else}
            <div class="slot">
              <span class="slot__label">Slot {index + 1}</span>
              <span class="slot__value faint">Trống</span>
              <span class="slot__label">sẵn sàng</span>
            </div>
          {/if}
        {/each}
      </div>
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Plan đang mở</h2>
        <button class="btn btn--ghost btn--sm" onclick={() => navigate('positions')}>Xem tất cả</button>
      </div>
      {#if openPlans.length === 0}
        <div class="empty">Chưa có plan nào được enter. Bắt đầu từ Quét thị trường.</div>
      {:else}
        <div class="table-wrap">
          <table class="table table--responsive">
            <thead>
              <tr><th>Symbol</th><th>Hướng</th><th class="num">Risk</th><th>Trạng thái</th></tr>
            </thead>
            <tbody>
              {#each openPlans.slice(0, 4) as plan (plan.id)}
                <tr>
                  <td class="symbol">{plan.symbol}</td>
                  <td data-label="Hướng"><span class="chip" class:chip--long={plan.side === 1} class:chip--short={plan.side === -1}>{plan.side === 1 ? 'LONG' : 'SHORT'}</span></td>
                  <td class="num" data-label="Risk">{pct(plan.riskPct, 2)}</td>
                  <td class="dim" data-label="Trạng thái">{plan.status.replace('ENTERED_', '')}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>
  </div>

  <section class="panel">
    <div class="panel__head">
      <h2 class="panel__title">Alert gần đây</h2>
      <button class="btn btn--ghost btn--sm" onclick={() => navigate('ops')}>Vận hành</button>
    </div>
    <AlertsList alerts={alerts.slice(0, 4)} onAck={ack} onOpen={(alert) => navigate('journal', { refId: String(alert.payload.planId ?? '') })} empty="Không có alert. Hệ thống im lặng là tốt." />
    <div class="panel__foot">
      <button class="btn btn--ghost btn--sm" onclick={() => navigate('ops')}>Xem tất cả alert</button>
    </div>
  </section>
</div>

<section class="panel" style="margin-top:24px">
  <div class="panel__head">
    <h2 class="panel__title">Tín hiệu mạnh nhất</h2>
    <span class="panel__meta">
      {#if scanRunning && scanProgress}
        đang quét {scanProgress.scanned}/{scanProgress.total || '…'} · {scanPct}%{#if scanEta !== null} · ~{scanEta}s{/if}
      {:else if scan}
        {scan.scanned} symbol · {strongRows.length} đạt ≥6/7
      {:else if scanning}
        đang tải kết quả quét…
      {:else}
        không có dữ liệu quét
      {/if}
    </span>
  </div>

  {#if scanRunning && scanProgress}
    <div class="track" style="margin-bottom:12px" role="progressbar" aria-valuenow={scanPct} aria-valuemin="0" aria-valuemax="100">
      <div class="track__fill" style="width:{scanPct}%"></div>
    </div>
  {/if}

  {#if !scan && !scanRunning}
    <div class="empty">
      {#if scanning}Đang tải kết quả quét…{:else}Chưa có dữ liệu quét. Mở “Quét thị trường” để chạy lượt đầu.{/if}
    </div>
  {:else if strongRows.length === 0}
    <div class="empty">
      {#if scanRunning && scanProgress}
        Đang quét {scanProgress.scanned}/{scanProgress.total || '…'} symbol — chưa có symbol nào đạt ≥6/7 trong phần đã quét.
      {:else}
        Không có symbol nào đạt ≥6/7 gate lúc này. Đây là kết quả bình thường — ưu tiên đứng ngoài.
      {/if}
    </div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Hướng</th>
            <th class="num">Giá</th>
            <th class="num">24h</th>
            <th>Gate</th>
            <th class="num">Stop</th>
            <th class="num">FeeR</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {#each strongRows as row (row.symbol)}
            <tr class="is-clickable" onclick={() => planFor(row)}>
              <td class="symbol">{row.symbol}</td>
              <td data-label="Hướng"><span class="chip" class:chip--long={row.side === 'LONG'} class:chip--short={row.side === 'SHORT'}>{row.side}</span></td>
              <td class="num" data-label="Giá">{money(row.price, 4)}</td>
              <td class="num" data-label="24h" class:pos={row.changePct > 0} class:neg={row.changePct < 0}>{signedPct(row.changePct)}</td>
              <td data-label="Gate"><Meter pass={row.pass} fails={row.fails} /></td>
              <td class="num" data-label="Stop">{row.stopPct === null ? '—' : pct(row.stopPct, 2)}</td>
              <td class="num" data-label="FeeR">{row.feeR === null ? '—' : row.feeR.toFixed(3)}</td>
              <td class="num" data-label="Hành động"><button class="btn btn--sm" onclick={(event) => { event.stopPropagation(); planFor(row); }}>Lập plan</button></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>

{#if analytics && analytics.trades > 0}
  <section class="panel" style="margin-top:24px">
    <div class="panel__head">
      <h2 class="panel__title">Hiệu suất đã đóng</h2>
      <span class="panel__meta">{analytics.trades} lệnh · max DD {analytics.metrics.maxDD.toFixed(2)}R</span>
    </div>
    <div class="track-legend" style="justify-content:flex-start;gap:32px">
      <span>Expectancy <strong>{analytics.metrics.avgR.toFixed(2)}R</strong></span>
      <span>Win rate <strong>{pct(analytics.metrics.winRate * 100, 1)}</strong></span>
      <span>Profit factor <strong>{Number.isFinite(analytics.metrics.pf) ? analytics.metrics.pf.toFixed(2) : '∞'}</strong></span>
      <span>TP1 hit <strong>{pct(analytics.metrics.tp1HitRate * 100, 1)}</strong></span>
    </div>
  </section>
{/if}

{#if universe}
  <p class="subline" style="margin-top:20px">
    Universe: exec {universe.exec.counts.total} ({universe.exec.counts.crypto} crypto / {universe.exec.counts.tradfi} tradfi)
    · data {universe.data.counts.total}
    · thiếu ở exec {universe.diff.missingInExec.length}
    · filter đổi {universe.diff.filterChanged.length}
  </p>
{/if}

{#if loading}
  <p class="subline">Đang tải số liệu…</p>
{/if}
