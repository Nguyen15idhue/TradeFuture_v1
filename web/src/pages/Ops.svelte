<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import { cachedApi } from '../lib/cache';
  import { invalidate, onRefresh } from '../lib/refresh';
  import { clock, duration, money, pct } from '../lib/format';
  import type { Navigate } from '../lib/nav';
  import type { AiMetricsResponse, AlertRow, AlertsResponse, HealthResponse, MonitorResponse } from '../lib/types';
  import AlertsList from '../components/AlertsList.svelte';
  import Icon from '../components/Icon.svelte';

  interface Props {
    navigate: Navigate;
    version: number;
  }
  const { navigate, version }: Props = $props();

  type Diff = { missingInExec: string[]; missingInData: string[]; filterChanged: string[]; contractTypeChanged: string[] };

  let health = $state<HealthResponse | null>(null);
  let monitor = $state<MonitorResponse | null>(null);
  let ai = $state<AiMetricsResponse | null>(null);
  let diff = $state<Diff | null>(null);
  let alerts = $state<AlertRow[]>([]);
  let loading = $state(true);
  let error = $state('');
  let reason = $state('manual');
  let armed = $state(false);
  let armedUntil = $state(0);
  let now = $state(Date.now());
  let killBusy = $state(false);
  let killMessage = $state('');

  $effect(() => {
    version;
    void load();
  });

  onMount(() => onRefresh('ops', () => void load()));

  $effect(() => {
    const timer = setInterval(() => {
      now = Date.now();
      if (armed && now >= armedUntil) armed = false;
    }, 500);
    return () => clearInterval(timer);
  });

  const killOn = $derived(monitor?.killSwitch.enabled ?? false);
  const monitorRunning = $derived(monitor?.monitor?.running ?? false);
  const armedLeft = $derived(Math.max(0, Math.ceil((armedUntil - now) / 1000)));
  const rateProd = $derived(monitor?.rate?.prod ?? null);
  const rateDemo = $derived(monitor?.rate?.demo ?? null);
  const ws = $derived(monitor?.stream?.ws ?? null);

  async function load(): Promise<void> {
    loading = true;
    error = '';
    const [healthResult, monitorResult, aiResult, diffResult, alertsResult] = await Promise.allSettled([
      cachedApi<HealthResponse>('ops:health', 15_000, '/api/health'),
      cachedApi<MonitorResponse>('ops:monitor', 5_000, '/api/ops/monitor'),
      cachedApi<AiMetricsResponse>('ops:ai', 15_000, '/api/ops/ai-metrics'),
      cachedApi<{ diff: Diff }>('ops:diff', 60_000, '/api/ops/env-diff'),
      cachedApi<AlertsResponse>('alerts:20', 10_000, '/api/alerts?limit=20')
    ]);
    if (healthResult.status === 'fulfilled') health = healthResult.value;
    if (monitorResult.status === 'fulfilled') monitor = monitorResult.value;
    if (aiResult.status === 'fulfilled') ai = aiResult.value;
    if (diffResult.status === 'fulfilled') diff = diffResult.value.diff;
    if (alertsResult.status === 'fulfilled') alerts = alertsResult.value.alerts;
    if ([healthResult, monitorResult, aiResult].every((result) => result.status === 'rejected')) error = 'Không đọc được trạng thái vận hành.';
    loading = false;
  }

  async function toggleKill(): Promise<void> {
    if (!armed) {
      armed = true;
      armedUntil = Date.now() + 5000;
      return;
    }
    armed = false;
    killBusy = true;
    killMessage = '';
    try {
      const response = await api<{ ok: boolean; code?: string; reply?: string; status?: { enabled: boolean } }>('/api/ops/kill-switch', {
        method: 'POST',
        body: JSON.stringify({ enabled: !killOn, confirm: true, reason })
      });
      killMessage = response.ok ? (response.status?.enabled ? 'Kill switch đã bật.' : 'Kill switch đã tắt.') : `${response.code}: ${response.reply}`;
      await load();
      invalidate(['overview', 'positions']);
    } catch (err) {
      killMessage = String(err);
    } finally {
      killBusy = false;
    }
  }

  async function ack(id: number): Promise<void> {
    await api(`/api/alerts/${id}/ack`, { method: 'POST' }).catch(() => null);
    const result = await api<AlertsResponse>('/api/alerts?limit=20').catch(() => null);
    if (result) alerts = result.alerts;
    invalidate('overview');
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Vận hành</h1>
    <p class="subline">
      {health ? `${health.dataEnv} → ${health.execEnv}` : 'đang tải'}
      <span class="sep">·</span>
      monitor {monitorRunning ? 'đang chạy' : 'tắt'}
      <span class="sep">·</span>
      kill switch {killOn ? 'BẬT' : 'tắt'}
    </p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => void load()}><Icon name="refresh" size={15} /> Làm mới</button>
  </div>
</div>

{#if error}
  <div class="error-line" style="margin-bottom:16px">{error}</div>
{/if}

<div class="kpi-strip">
  <div class="kpi kpi--lead">
    <span class="kpi__label">API / DB</span>
    <span class="kpi__value">{health ? `${health.ok ? 'Ổn' : 'Lỗi'} · DB ${health.db}` : '—'}</span>
    <span class="kpi__note">{health ? `env ${health.env}` : 'chưa có phản hồi'}</span>
  </div>
  <div class="kpi">
    <span class="kpi__label">Monitor</span>
    <span class="kpi__value">{monitorRunning ? 'Chạy' : 'Tắt'}</span>
    <span class="kpi__note">{monitor?.monitor?.lastTickAt ? `tick ${clock(monitor.monitor.lastTickAt)}` : 'chưa tick'}</span>
  </div>
  <div class="kpi">
    <span class="kpi__label">Kill switch</span>
    <span class="kpi__value" class:neg={killOn}>{killOn ? 'BẬT' : 'Tắt'}</span>
    <span class="kpi__note">{monitor?.killSwitch.reason || 'không chặn plan'}</span>
  </div>
  <div class="kpi">
    <span class="kpi__label">AI cost hôm nay</span>
    <span class="kpi__value">{ai ? money(ai.summary.dailyCostUsd, 4) : '—'}</span>
    <span class="kpi__note">{ai ? `${ai.summary.count} call · ${ai.summary.errors} lỗi` : 'chưa có số'}</span>
  </div>
</div>

<div class="grid-2">
  <div class="stack">
    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Kill switch</h2>
        <span class="panel__meta">không huỷ SL/TP</span>
      </div>
      <p class="faint" style="font-size:var(--fs-small);margin-bottom:14px">
        Bật kill switch sẽ dừng monitor và chặn plan mới. SL/TP đang đặt trên sàn được giữ nguyên.
        Cần xác nhận 2 bước.
      </p>
      <div class="form-row">
        <div class="field field--grow">
          <label for="kill-reason">Lý do</label>
          <input id="kill-reason" class="input" bind:value={reason} placeholder="manual / maintenance / incident" />
        </div>
        <button class="btn" class:btn--armed={armed} class:btn--danger={!armed} onclick={() => void toggleKill()} disabled={killBusy}>
          {#if killBusy}
            Đang gửi…
          {:else if armed}
            Nhấn lần nữa để {killOn ? 'tắt' : 'bật'} ({armedLeft}s)
          {:else}
            {killOn ? 'Tắt kill switch' : 'Bật kill switch'}
          {/if}
        </button>
      </div>
      {#if killMessage}
        <div class="notice" style="margin-top:14px">{killMessage}</div>
      {/if}
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">AI usage</h2>
        {#if ai?.overBudget}<span class="chip chip--bad">vượt budget</span>{/if}
      </div>
      {#if !ai}
        <div class="empty">Chưa có số liệu AI.</div>
      {:else}
        <dl class="facts">
          <div><dt>Cost hôm nay</dt><dd>{money(ai.summary.dailyCostUsd, 4)}</dd></div>
          <div><dt>Tổng cost</dt><dd>{money(ai.summary.costUsd, 4)}</dd></div>
          <div><dt>Calls</dt><dd>{ai.summary.count}</dd></div>
          <div><dt>Lỗi</dt><dd>{ai.summary.errors}</dd></div>
          <div><dt>Latency p50</dt><dd>{duration(ai.summary.p50Ms)}</dd></div>
          <div><dt>Latency p95</dt><dd>{duration(ai.summary.p95Ms)}</dd></div>
          <div><dt>Tokens in</dt><dd>{ai.summary.tokensIn}</dd></div>
          <div><dt>Tokens out</dt><dd>{ai.summary.tokensOut}</dd></div>
        </dl>
      {/if}
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Binance request budget</h2>
        <span class="panel__meta">{ws ? `WS ${ws.connected ? 'live' : 'off'}` : 'WS tắt'}</span>
      </div>
      {#if !rateProd}
        <div class="empty">Chưa có số liệu limiter.</div>
      {:else}
        <dl class="facts">
          <div><dt>Prod weight/phút</dt><dd>{rateProd.weightPerMinute}</dd></div>
          <div><dt>Prod token còn</dt><dd>{rateProd.tokens.toFixed(0)}</dd></div>
          <div><dt>Prod req/s</dt><dd>{rateProd.requestsLastSecond}/{rateProd.maxRequestsPerSecond}</dd></div>
          <div><dt>Prod queue</dt><dd>{rateProd.queued}</dd></div>
          <div><dt>Demo token còn</dt><dd>{rateDemo ? rateDemo.tokens.toFixed(0) : '—'}</dd></div>
          <div><dt>WS quote</dt><dd>{ws ? `${ws.quotes}/${ws.symbols}` : '—'}</dd></div>
        </dl>
        {#if rateProd.banUntil || rateDemo?.banUntil}
          <div class="error-line" style="margin-top:10px">
            Binance đang chặn IP
            {#if rateProd.banUntil} · prod đến {clock(rateProd.banUntil)}{/if}
            {#if rateDemo?.banUntil} · demo đến {clock(rateDemo.banUntil)}{/if}
          </div>
        {/if}
        {#if ws && !ws.connected && ws.lastError}
          <p class="help" style="margin-top:8px">WS: {ws.lastError} — giá sẽ fallback REST có giãn cách.</p>
        {/if}
      {/if}
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Sao lưu</h2>
        <span class="panel__meta">backup hằng ngày</span>
      </div>
      <p class="faint" style="font-size:var(--fs-small)">
        Chạy <code>bash scripts/backup.sh</code> trên máy chủ (hoặc cron hằng ngày). Restore bằng
        <code>bash scripts/restore.sh &lt;file&gt;</code>. Xem <code>docs/runbook.md</code>.
      </p>
    </section>
  </div>

  <section class="panel">
    <div class="panel__head">
      <h2 class="panel__title">Alert gần đây</h2>
      <span class="panel__meta">{alerts.filter((alert) => !alert.ackAt).length} chờ</span>
    </div>
    <AlertsList {alerts} onAck={ack} onOpen={(alert) => navigate('journal', { refId: String(alert.payload.planId ?? '') })} empty="Không có alert." />
  </section>
</div>

<section class="panel" style="margin-top:24px">
  <div class="panel__head">
    <h2 class="panel__title">Chênh lệch universe data / exec</h2>
    <span class="panel__meta">{health ? `${health.dataEnv} vs ${health.execEnv}` : '—'}</span>
  </div>
  {#if !diff}
    <div class="empty">Chưa có diff universe.</div>
  {:else}
    <dl class="facts">
      <div><dt>Thiếu ở exec</dt><dd>{diff.missingInExec.length}</dd></div>
      <div><dt>Thiếu ở data</dt><dd>{diff.missingInData.length}</dd></div>
      <div><dt>Filter đổi</dt><dd>{diff.filterChanged.length}</dd></div>
      <div><dt>Contract type đổi</dt><dd>{diff.contractTypeChanged.length}</dd></div>
    </dl>
    {#if diff.missingInExec.length}
      <p class="faint" style="font-size:var(--fs-small);margin-top:10px">
        Thiếu ở exec: <span class="mono">{diff.missingInExec.slice(0, 12).join(', ')}</span>{diff.missingInExec.length > 12 ? '…' : ''}
      </p>
    {/if}
    <div class="panel__foot">
      <button class="btn btn--sm" onclick={() => navigate('settings')}>Xem cấu hình env</button>
    </div>
  {/if}
</section>

{#if loading}
  <p class="subline" style="margin-top:14px">Đang tải trạng thái…</p>
{/if}
