<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import { cachedApi } from '../lib/cache';
  import { onRefresh } from '../lib/refresh';
  import { compact, money, pct, price, signedPct } from '../lib/format';
  import Freshness from '../components/Freshness.svelte';
  import type { Navigate } from '../lib/nav';
  import type { CandlesResponse, FactPackView, PlanResponse } from '../lib/types';
  import Icon from '../components/Icon.svelte';
  import PriceChart from '../components/PriceChart.svelte';

  interface Props {
    navigate: Navigate;
    version: number;
    symbol: string;
    horizon: number;
    side: 1 | -1;
  }
  const { navigate, version, symbol, horizon: initialHorizon, side: initialSide }: Props = $props();

  let pack = $state<FactPackView | null>(null);
  let bars = $state<CandlesResponse['bars']>([]);
  let loading = $state(true);
  let error = $state('');
  // svelte-ignore state_referenced_locally
  let horizon = $state(initialHorizon);
  // svelte-ignore state_referenced_locally
  let side = $state<1 | -1>(initialSide);
  let evaluating = $state(false);
  let plan = $state<PlanResponse | null>(null);
  let planError = $state('');

  $effect(() => {
    version;
    symbol;
    void load();
  });

  onMount(() => onRefresh('symbol', () => void load()));

  const change24h = $derived.by(() => {
    if (bars.length < 2) return null;
    const first = bars[Math.max(0, bars.length - 25)]!.c;
    const last = bars[bars.length - 1]!.c;
    return first > 0 ? (last / first - 1) * 100 : null;
  });

  async function load(): Promise<void> {
    loading = true;
    error = '';
    plan = null;
    planError = '';
    const [packResult, candleResult] = await Promise.allSettled([
      cachedApi<FactPackView>(`fact:${symbol}`, 15_000, `/api/fact/${symbol}`),
      cachedApi<CandlesResponse>(`candles:${symbol}`, 60_000, `/api/candles/${symbol}?interval=1h&limit=160`)
    ]);
    if (packResult.status === 'fulfilled') pack = packResult.value;
    else error = `Không lấy được fact pack ${symbol}.`;
    if (candleResult.status === 'fulfilled') bars = candleResult.value.bars;
    loading = false;
  }

  async function evaluate(): Promise<void> {
    evaluating = true;
    planError = '';
    try {
      const result = await api<PlanResponse>('/api/plan', {
        method: 'POST',
        body: JSON.stringify({ symbol, horizonHours: horizon, side: side === 1 ? 'long' : 'short' })
      });
      plan = result;
    } catch (err) {
      planError = String(err);
      plan = null;
    } finally {
      evaluating = false;
    }
  }

  function toTicket(): void {
    if (!plan) return;
    navigate('ticket', { symbol, horizon, side, plan });
  }
</script>

<div>
  <button class="back" onclick={() => navigate('scan')}>
    <Icon name="back" size={15} /> Quét thị trường
  </button>
</div>

<div class="page-head">
  <div class="page-head__text">
    <h1>
      {symbol}
      {#if pack}<span class="chip" style="margin-left:8px">{pack.class === 'tradfi' ? 'TradFi' : 'Crypto'}</span>{/if}
    </h1>
    <p class="subline">
      {#if pack}
        <span class="mono" style="font-size:18px;color:var(--text)">{money(pack.price.last, 4)}</span>
        {#if change24h !== null}
          <span class="delta" class:delta--good={change24h > 0} class:delta--bad={change24h < 0}>{signedPct(change24h)} / 24h</span>
        {/if}
        <span class="sep">·</span> spread {pct(pack.price.spreadPct, 3)}
        <span class="sep">·</span> {pack.dataEnv} → {pack.execEnv}
        <span class="sep">·</span> <Freshness asOf={pack.ts} label="fact pack" />
      {:else if loading}
        Đang tải fact pack…
      {:else}
        {error}
      {/if}
    </p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => void load()}>
      <Icon name="refresh" size={15} /> Làm mới
    </button>
    <button class="btn btn--primary" onclick={() => void evaluate()} disabled={evaluating || !pack}>
      {evaluating ? 'Đang đánh giá…' : 'Đánh giá plan'}
    </button>
  </div>
</div>

<div class="grid-2">
  <section class="panel">
    <div class="panel__head">
      <h2 class="panel__title">Giá đóng cửa · 1h</h2>
      <span class="panel__meta">{bars.length} nến đã đóng</span>
    </div>
    {#if loading}
      <div class="chart__empty">Đang tải nến…</div>
    {:else}
      <PriceChart {bars} />
    {/if}
  </section>

  <section class="panel">
    <div class="panel__head">
      <h2 class="panel__title">Fact pack</h2>
      {#if pack}<span class="panel__meta mono">#{pack.hash.slice(0, 8)}</span>{/if}
    </div>
    {#if !pack}
      <div class="empty">Không có fact pack.</div>
    {:else}
      <dl class="facts">
        <div><dt>ATR 1h</dt><dd>{pct(pack.structure.atr1hPct, 2)}</dd></div>
        <div><dt>ADX 1h</dt><dd>{pack.structure.adx1h === null ? '—' : pack.structure.adx1h.toFixed(1)}</dd></div>
        <div><dt>EMA20 / EMA50 1h</dt><dd>{price(pack.structure.ema20_1h)} / {price(pack.structure.ema50_1h)}</dd></div>
        <div><dt>Dist EMA4h (ATR)</dt><dd>{pack.structure.distEma4hAtr === null ? '—' : pack.structure.distEma4hAtr.toFixed(2)}</dd></div>
        <div><dt>Swing6 low / high</dt><dd>{price(pack.structure.swing6?.low)} / {price(pack.structure.swing6?.high)}</dd></div>
        <div><dt>VWAP session</dt><dd>{price(pack.structure.vwapSession)}</dd></div>
        <div><dt>Taker3</dt><dd>{pack.flow.taker3 === null ? '—' : pct(pack.flow.taker3 * 100, 1)}</dd></div>
        <div><dt>CVD</dt><dd>{compact(pack.flow.cvd)}</dd></div>
        <div><dt>Funding</dt><dd>{pack.derivatives.funding ? pct(pack.derivatives.funding.fundingRate * 100, 4) : '—'}</dd></div>
        <div><dt>OI Δ</dt><dd>{pack.derivatives.oiDelta ? signedPct(pack.derivatives.oiDelta.pct, 2) : '—'}</dd></div>
        <div><dt>Beta BTC</dt><dd>{pack.context.beta === null ? '—' : pack.context.beta.toFixed(2)}</dd></div>
        <div><dt>Session</dt><dd>{pack.context.session.session}</dd></div>
        <div><dt>Tick / Step</dt><dd>{pack.contract ? `${pack.contract.tickSize} / ${pack.contract.stepSize}` : '—'}</dd></div>
        <div><dt>Min notional</dt><dd>{pack.contract ? money(pack.contract.minNotional, 0) : '—'}</dd></div>
      </dl>
    {/if}
  </section>
</div>

<div class="grid-2" style="margin-top:24px">
  <section class="panel">
    <div class="panel__head">
      <h2 class="panel__title">Đánh giá plan</h2>
      <span class="panel__meta">không tự vào lệnh</span>
    </div>

    <div class="filter-bar">
      <div class="tabs" role="tablist" aria-label="Horizon">
        {#each [4, 8, 24, 48] as hours}
          <button role="tab" aria-selected={horizon === hours} class:is-active={horizon === hours} onclick={() => (horizon = hours)}>{hours}h</button>
        {/each}
      </div>
      <div class="tabs" role="tablist" aria-label="Hướng">
        <button role="tab" aria-selected={side === 1} class:is-active={side === 1} onclick={() => (side = 1)}>Long</button>
        <button role="tab" aria-selected={side === -1} class:is-active={side === -1} onclick={() => (side = -1)}>Short</button>
      </div>
      <span class="spacer"></span>
      <button class="btn btn--primary" onclick={() => void evaluate()} disabled={evaluating || !pack}>
        {evaluating ? 'Đang đánh giá…' : 'Đánh giá'}
      </button>
    </div>

    {#if planError}
      <div class="error-line">{planError}</div>
    {:else if !plan}
      <div class="empty">Chọn horizon và hướng, rồi đánh giá. Plan chỉ được tạo khi mọi gate pass và AI đồng ý.</div>
    {:else if plan.ok && plan.data?.plan}
      {@const view = plan.data.plan}
      <div class="plan-grid">
        <div><span>Entry</span><strong>{price(view.entry)}</strong></div>
        <div><span>SL</span><strong>{price(view.sl)}</strong></div>
        <div><span>TP1</span><strong>{price(view.tp1)}</strong></div>
        <div><span>TP2</span><strong>{price(view.tp2)}</strong></div>
        <div><span>Qty</span><strong>{view.qty}</strong></div>
        <div><span>Risk</span><strong>{pct(view.riskPct, 2)}</strong></div>
        <div><span>Stop</span><strong>{pct(view.stopPct, 2)}</strong></div>
        <div><span>FeeR</span><strong>{view.feeR.toFixed(3)}</strong></div>
        <div><span>Funding</span><strong>{view.fundingCostR === undefined ? '—' : `${view.fundingCostR.toFixed(3)}R`}</strong></div>
        <div><span>Notional</span><strong>{money(view.notional, 0)}</strong></div>
      </div>
      <div class="track-legend" style="margin-top:12px">
        <span>Risk USDT <strong>{money(view.riskUsdt, 2)}</strong></span>
        <span>Margin <strong>{money(view.margin, 2)}</strong></span>
        <span>Time stop <strong>{new Date(view.timeStop).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</strong></span>
      </div>
      <div class="panel__foot">
        <button class="btn btn--primary" onclick={toTicket}>Sang ticket xác nhận</button>
      </div>
    {:else}
      <div class="notice" style="margin-bottom:12px">
        {plan.code ?? 'NO_TRADE'} — {plan.reply.split('\n')[0]}
      </div>
      {#if plan.data?.reasons?.length}
        <ul class="gate-list">
          {#each plan.data.reasons.slice(0, 8) as reason}
            <li class="fail">{reason}</li>
          {/each}
        </ul>
      {/if}
    {/if}
  </section>

  <section class="panel">
    <div class="panel__head">
      <h2 class="panel__title">AI memo & gate</h2>
      {#if plan?.data?.aiVerdict}<span class="chip chip--ok">{plan.data.aiVerdict}</span>{/if}
      {#if plan?.data?.ai}<span class="chip" class:chip--ok={plan.data.ai.verdict === 'ENTER'} class:chip--bad={plan.data.ai.verdict !== 'ENTER'}>{plan.data.ai.verdict}</span>{/if}
    </div>

    {#if plan?.data?.ai?.reasons?.length}
      <ul class="gate-list" style="margin-bottom:12px">
        {#each plan.data.ai.reasons.slice(0, 6) as reason}
          <li>{reason}</li>
        {/each}
      </ul>
    {:else if plan && !plan.data?.ai && !plan.data?.aiVerdict}
      <p class="faint" style="font-size:var(--fs-small);margin-bottom:12px">
        AI chưa cấu hình hoặc chưa chạy — plan sẽ bị chặn với NO_TRADE/AI_UNAVAILABLE.
      </p>
    {/if}

    {#if plan?.data?.gates?.length}
      <ul class="gate-list">
        {#each plan.data.gates as gate}
          <li class:pass={gate.pass} class:fail={!gate.pass}>
            {gate.id}: {gate.pass ? 'pass' : 'fail'}
          </li>
        {/each}
      </ul>
    {:else}
      <div class="empty">Chưa có gate nào. Đánh giá một plan để xem 8–14 gate áp dụng.</div>
    {/if}
  </section>
</div>
