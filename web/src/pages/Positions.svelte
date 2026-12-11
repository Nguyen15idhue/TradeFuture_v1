<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import { cachedApi } from '../lib/cache';
  import { invalidate, onRefresh } from '../lib/refresh';
  import { money, pct, price, signed } from '../lib/format';
  import Freshness from '../components/Freshness.svelte';
  import type { Navigate } from '../lib/nav';
  import type { AlertRow, AlertsResponse, MonitorResponse, StatusResponse, StoredPlanView } from '../lib/types';
  import AlertsList from '../components/AlertsList.svelte';
  import Icon from '../components/Icon.svelte';

  interface Props {
    navigate: Navigate;
    version: number;
  }
  const { navigate, version }: Props = $props();

  let status = $state<StatusResponse | null>(null);
  let alerts = $state<AlertRow[]>([]);
  let monitorStates = $state<NonNullable<MonitorResponse['states']>>([]);
  let loading = $state(true);
  let error = $state('');
  let armedSymbol = $state('');
  let armedUntil = $state(0);
  let now = $state(Date.now());
  let closing = $state('');
  let closeResult = $state('');

  $effect(() => {
    version;
    void load();
  });

  onMount(() => onRefresh('positions', () => void load()));

  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  const positions = $derived(status?.data?.positions ?? []);
  const algos = $derived(status?.data?.algos ?? []);
  const plans = $derived((status?.data?.plans ?? []).filter((plan) => plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER'));

  async function load(): Promise<void> {
    loading = true;
    error = '';
    const [statusResult, alertsResult, monitorResult] = await Promise.allSettled([
      cachedApi<StatusResponse>('status', 5_000, '/api/status'),
      cachedApi<AlertsResponse>('alerts:10', 10_000, '/api/alerts?limit=10'),
      cachedApi<MonitorResponse>('ops:monitor', 5_000, '/api/ops/monitor')
    ]);
    if (statusResult.status === 'fulfilled') {
      status = statusResult.value;
      if (!statusResult.value.ok) error = statusResult.value.reply;
    } else {
      error = 'Không đọc được vị thế.';
    }
    if (alertsResult.status === 'fulfilled') alerts = alertsResult.value.alerts;
    if (monitorResult.status === 'fulfilled') monitorStates = monitorResult.value.states ?? [];
    loading = false;
  }

  function stateFor(symbol: string): NonNullable<MonitorResponse['states']>[number] | undefined {
    const plan = plans.find((item) => item.plan.symbol === symbol);
    return monitorStates.find((state) => state.planId === plan?.id || state.symbol === symbol);
  }

  function planFor(symbol: string): StoredPlanView | undefined {
    return plans.find((plan) => plan.plan.symbol === symbol);
  }

  function algosFor(symbol: string): { sl: number | null; tp1: number | null; tp2: number | null } {
    const list = algos.filter((algo) => algo.symbol === symbol);
    const sl = list.find((algo) => algo.orderType.includes('STOP'));
    const tps = list.filter((algo) => algo.orderType.includes('TAKE_PROFIT'));
    return {
      sl: sl ? Number(sl.triggerPrice) : null,
      tp1: tps[0] ? Number(tps[0].triggerPrice) : null,
      tp2: tps[1] ? Number(tps[1].triggerPrice) : null
    };
  }

  function arm(symbol: string): void {
    if (armedSymbol === symbol && now < armedUntil) {
      void close(symbol);
      return;
    }
    armedSymbol = symbol;
    armedUntil = Date.now() + 5000;
  }

  async function close(symbol: string): Promise<void> {
    closing = symbol;
    closeResult = '';
    try {
      const response = await api<{ ok: boolean; reply: string; code?: string }>('/api/close', {
        method: 'POST',
        body: JSON.stringify({ symbol })
      });
      closeResult = response.reply;
      if (!response.ok) error = response.code ?? 'CLOSE_FAILED';
      else {
        await load();
        invalidate(['journal', 'ops', 'overview']);
      }
    } catch (err) {
      error = String(err);
    } finally {
      closing = '';
      armedSymbol = '';
    }
  }

  async function ack(id: number): Promise<void> {
    await api(`/api/alerts/${id}/ack`, { method: 'POST' }).catch(() => null);
    const result = await api<AlertsResponse>('/api/alerts?limit=10').catch(() => null);
    if (result) alerts = result.alerts;
    invalidate('ops');
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Vị thế</h1>
    <p class="subline">
      {positions.length} vị thế trên sàn
      <span class="sep">·</span>
      {plans.length} plan đang quản lý
      <span class="sep">·</span>
      {algos.length} algo bảo vệ
      <span class="sep">·</span>
      <Freshness asOf={status?.data?.asOf ?? null} label="vị thế" />
    </p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => void load()}><Icon name="refresh" size={15} /> Làm mới</button>
    <button class="btn btn--primary" onclick={() => navigate('scan')}>Tìm kèo</button>
  </div>
</div>

{#if error}
  <div class="notice" style="margin-bottom:16px">{error}</div>
{/if}
{#if closeResult}
  <div class="notice" style="margin-bottom:16px">{closeResult}</div>
{/if}

<div class="grid-2">
  <div class="stack">
    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Vị thế trên sàn</h2>
        <span class="panel__meta">mark price từ exec env</span>
      </div>
      {#if loading}
        {#each Array.from({ length: 3 }) as _}<span class="skeleton skeleton--row" style="display:block"></span>{/each}
      {:else if positions.length === 0}
        <div class="empty">
          Không có vị thế mở trên sàn. Paper plan vẫn được quản lý ở bảng dưới.
        </div>
      {:else}
        <div class="desktop-only">
          <div class="table-wrap">
            <table class="table table--responsive">
            <thead>
              <tr>
                <th>Symbol</th><th class="num">Qty</th><th class="num">Entry</th><th class="num">Mark</th>
                <th class="num">uPnL</th><th class="num">SL</th><th class="num">TP1</th><th class="num">TP2</th><th>Monitor</th><th></th>
              </tr>
            </thead>
            <tbody>
              {#each positions as position (position.symbol)}
                {@const pnl = Number(position.unRealizedProfit)}
                {@const protection = algosFor(position.symbol)}
                <tr>
                  <td class="symbol">{position.symbol}<span class="faint"> · {position.leverage}x</span></td>
                  <td class="num" data-label="Qty">{Number(position.positionAmt)}</td>
                  <td class="num" data-label="Entry">{price(Number(position.entryPrice))}</td>
                  <td class="num" data-label="Mark">{price(Number(position.markPrice))}</td>
                  <td class="num" data-label="uPnL" class:pos={pnl > 0} class:neg={pnl < 0}>{signed(pnl, 2)}</td>
                  <td class="num" data-label="SL">{protection.sl === null ? '—' : price(protection.sl)}</td>
                  <td class="num" data-label="TP1">{protection.tp1 === null ? '—' : price(protection.tp1)}</td>
                  <td class="num" data-label="TP2">{protection.tp2 === null ? '—' : price(protection.tp2)}</td>
                  <td data-label="Monitor">
                    {#if stateFor(position.symbol)}
                      {@const monitor = stateFor(position.symbol)!}
                      <span class="chip">{monitor.state}</span>
                      <span class="faint"> · {monitor.lastAction}</span>
                    {:else}
                      <span class="faint">—</span>
                    {/if}
                  </td>
                  <td class="num" data-label="Hành động">
                    <button
                      class="btn btn--danger btn--sm"
                      class:btn--armed={armedSymbol === position.symbol && now < armedUntil}
                      onclick={() => arm(position.symbol)}
                      disabled={closing === position.symbol}
                    >
                      {#if closing === position.symbol}Đang đóng…{:else if armedSymbol === position.symbol && now < armedUntil}Chắc chắn? {Math.ceil((armedUntil - now) / 1000)}s{:else}Đóng{/if}
                    </button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
          </div>
        </div>
        <div class="mobile-only">
          {#each positions as position (position.symbol)}
            {@const pnl = Number(position.unRealizedProfit)}
            {@const protection = algosFor(position.symbol)}
            <div class="mobile-row" style="cursor:default">
              <div class="mobile-row__top">
                <span class="symbol">{position.symbol}<span class="faint"> · {position.leverage}x</span></span>
                <span class="mobile-row__num" class:pos={pnl > 0} class:neg={pnl < 0}>{signed(pnl, 2)}</span>
              </div>
              <div class="mobile-row__mid">
                <span>{Number(position.positionAmt)} qty</span>
                <span class="sep">·</span>
                <span>entry {price(Number(position.entryPrice))}</span>
                <span class="sep">·</span>
                <span>mark {price(Number(position.markPrice))}</span>
                <span class="sep">·</span>
                <span>SL {protection.sl === null ? '—' : price(protection.sl)}</span>
                <span class="sep">·</span>
                <span>TP1 {protection.tp1 === null ? '—' : price(protection.tp1)}</span>
              </div>
              <div style="margin-top:6px">
                <button
                  class="btn btn--danger btn--sm"
                  class:btn--armed={armedSymbol === position.symbol && now < armedUntil}
                  onclick={() => arm(position.symbol)}
                  disabled={closing === position.symbol}
                >
                  {#if closing === position.symbol}Đang đóng…{:else if armedSymbol === position.symbol && now < armedUntil}Chắc chắn? {Math.ceil((armedUntil - now) / 1000)}s{:else}Đóng{/if}
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Plan đang quản lý</h2>
        <span class="panel__meta">journal + time stop</span>
      </div>
      {#if plans.length === 0}
        <div class="empty">Chưa có plan nào được enter. Plan mới tạo nằm ở trạng thái NEW và chưa tính risk.</div>
      {:else}
        <div class="table-wrap">
          <table class="table table--responsive">
            <thead>
              <tr><th>Symbol</th><th>Hướng</th><th class="num">Entry</th><th class="num">SL</th><th class="num">TP1</th><th class="num">Risk</th><th>Trạng thái</th><th>Monitor</th><th>Time stop</th></tr>
            </thead>
            <tbody>
              {#each plans as plan (plan.id)}
                <tr>
                  <td class="symbol">{plan.plan.symbol}</td>
                  <td data-label="Hướng"><span class="chip" class:chip--long={plan.plan.side === 1} class:chip--short={plan.plan.side === -1}>{plan.plan.side === 1 ? 'LONG' : 'SHORT'}</span></td>
                  <td class="num" data-label="Entry">{price(plan.plan.entry)}</td>
                  <td class="num" data-label="SL">{price(plan.plan.sl)}</td>
                  <td class="num" data-label="TP1">{price(plan.plan.tp1)}</td>
                  <td class="num" data-label="Risk">{pct(plan.plan.riskPct, 2)}</td>
                  <td data-label="Trạng thái"><span class="chip" class:chip--ok={plan.status === 'ENTERED_LIVE'}>{plan.status.replace('ENTERED_', '')}</span></td>
                  <td data-label="Monitor">
                    {#if stateFor(plan.plan.symbol)}
                      {@const monitor = stateFor(plan.plan.symbol)!}
                      <span class="chip">{monitor.state}</span>
                      <span class="faint"> · {monitor.lastAction}</span>
                    {:else}
                      <span class="faint">—</span>
                    {/if}
                  </td>
                  <td class="dim" data-label="Time stop">{new Date(plan.plan.timeStop).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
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
      <h2 class="panel__title">Alert</h2>
      <span class="panel__meta">{alerts.filter((alert) => !alert.ackAt).length} chờ</span>
    </div>
    <AlertsList {alerts} onAck={ack} onOpen={(alert) => navigate('journal', { refId: String(alert.payload.planId ?? '') })} empty="Không có alert." />
    {#if algos.length > 0}
      <div class="track-legend" style="margin-top:12px">
        <span>Algo đang bảo vệ <strong>{algos.length}</strong></span>
        <span>{algos.filter((algo) => algo.orderType.includes('STOP')).length} SL · {algos.filter((algo) => algo.orderType.includes('TAKE_PROFIT')).length} TP</span>
      </div>
    {/if}
  </section>
</div>
