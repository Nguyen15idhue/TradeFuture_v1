<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import { cachedApi } from '../lib/cache';
  import { invalidate, onRefresh } from '../lib/refresh';
  import { dateTime, duration, money, pct, price, signed } from '../lib/format';
  import Freshness from '../components/Freshness.svelte';
  import AlertsList from '../components/AlertsList.svelte';
  import Pager from '../components/Pager.svelte';
  import Icon from '../components/Icon.svelte';
  import type { Navigate } from '../lib/nav';
  import type {
    AlertRow,
    AlertsResponse,
    MonitorResponse,
    PendingResponse,
    ReportPeriod,
    StatusResponse,
    TradeFillView,
    TradeRow,
    TradesResponse
  } from '../lib/types';

  interface Props {
    navigate: Navigate;
    version: number;
  }
  const { navigate, version }: Props = $props();

  const periods: Array<{ id: ReportPeriod; label: string }> = [
    { id: 'day', label: '24 giờ' },
    { id: 'week', label: '7 ngày' },
    { id: 'month', label: '30 ngày' }
  ];

  let status = $state<StatusResponse | null>(null);
  let alerts = $state<AlertRow[]>([]);
  let monitorStates = $state<NonNullable<MonitorResponse['states']>>([]);
  let pending = $state<PendingResponse | null>(null);
  let trades = $state<TradeRow[]>([]);
  let loading = $state(true);
  let tradesLoading = $state(false);
  let error = $state('');
  let closeResult = $state('');
  let closing = $state('');
  let armedSymbol = $state('');
  let armedUntil = $state(0);
  let now = $state(Date.now());
  let historyPeriod = $state<ReportPeriod>('week');
  let showInactive = $state(false);

  type Tab = 'positions' | 'pending' | 'history' | 'fills';
  type PageKey = 'positions' | 'orders' | 'plans' | 'history' | 'fills';
  let activeTab = $state<Tab>('positions');
  let pageSize = $state(10);
  let page = $state<Record<PageKey, number>>({ positions: 1, orders: 1, plans: 1, history: 1, fills: 1 });

  $effect(() => {
    version;
    void load();
  });

  onMount(() => {
    const storedTab = localStorage.getItem('positions.tab');
    if (storedTab && ['positions', 'pending', 'history', 'fills'].includes(storedTab)) activeTab = storedTab as Tab;
    const off = onRefresh('positions', () => void load());
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return;
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      event.preventDefault();
      showInactive = !showInactive;
    };
    window.addEventListener('keydown', onKey);
    return () => {
      off();
      window.removeEventListener('keydown', onKey);
    };
  });

  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  const positions = $derived(status?.data?.positions ?? []);
  const algos = $derived(status?.data?.algos ?? []);
  const livePlans = $derived((status?.data?.plans ?? []).filter((plan) => plan.status === 'ENTERED_LIVE' || plan.status === 'ENTERED_PAPER'));
  const openOrders = $derived(pending?.orders ?? []);
  const waitingPlans = $derived(pending?.plans ?? []);
  const inactivePlans = $derived(showInactive ? (pending?.inactive ?? []) : []);

  interface FillRow extends TradeFillView {
    symbol: string;
    role: string;
    tradeId: number;
  }

  const fillRows = $derived.by(() => {
    const rows: FillRow[] = [];
    for (const trade of trades) {
      for (const fill of trade.entryFills ?? []) {
        rows.push({ ...fill, symbol: trade.symbol, role: 'Vào', tradeId: trade.id });
      }
      for (const fill of trade.fills ?? []) {
        rows.push({ ...fill, symbol: trade.symbol, role: 'Thoát', tradeId: trade.id });
      }
    }
    return rows.sort((left, right) => right.time - left.time).slice(0, 300);
  });

  const historyRows = $derived([...trades].reverse());
  const allPlans = $derived([...waitingPlans, ...inactivePlans]);
  const pagedPositions = $derived(positions.slice((page.positions - 1) * pageSize, page.positions * pageSize));
  const pagedOrders = $derived(openOrders.slice((page.orders - 1) * pageSize, page.orders * pageSize));
  const pagedPlans = $derived(allPlans.slice((page.plans - 1) * pageSize, page.plans * pageSize));
  const pagedHistory = $derived(historyRows.slice((page.history - 1) * pageSize, page.history * pageSize));
  const pagedFills = $derived(fillRows.slice((page.fills - 1) * pageSize, page.fills * pageSize));

  function setPage(key: PageKey, value: number): void {
    page[key] = value;
  }

  function setPageSize(value: number): void {
    pageSize = value;
    page = { positions: 1, orders: 1, plans: 1, history: 1, fills: 1 };
  }

  $effect(() => {
    localStorage.setItem('positions.tab', activeTab);
  });

  $effect(() => {
    const counts: Record<PageKey, number> = {
      positions: positions.length,
      orders: openOrders.length,
      plans: allPlans.length,
      history: historyRows.length,
      fills: fillRows.length
    };
    for (const key of Object.keys(counts) as PageKey[]) {
      const max = Math.max(1, Math.ceil(counts[key] / pageSize));
      if (page[key] > max) page[key] = max;
    }
  });

  async function load(): Promise<void> {
    loading = true;
    error = '';
    const [statusResult, alertsResult, monitorResult, pendingResult, tradesResult] = await Promise.allSettled([
      cachedApi<StatusResponse>('status', 5_000, '/api/status'),
      cachedApi<AlertsResponse>('alerts:20', 10_000, '/api/alerts?limit=20'),
      cachedApi<MonitorResponse>('ops:monitor', 5_000, '/api/ops/monitor'),
      cachedApi<PendingResponse>('orders', 5_000, '/api/orders'),
      cachedApi<TradesResponse>(`trades:${historyPeriod}`, 10_000, `/api/trades?period=${historyPeriod}&limit=500`)
    ]);
    if (statusResult.status === 'fulfilled') {
      status = statusResult.value;
      if (!statusResult.value.ok) error = statusResult.value.reply;
    } else {
      error = 'Không đọc được vị thế.';
    }
    if (alertsResult.status === 'fulfilled') alerts = alertsResult.value.alerts;
    if (monitorResult.status === 'fulfilled') monitorStates = monitorResult.value.states ?? [];
    if (pendingResult.status === 'fulfilled') pending = pendingResult.value;
    if (tradesResult.status === 'fulfilled') trades = tradesResult.value.trades;
    loading = false;
  }

  async function loadTrades(): Promise<void> {
    tradesLoading = true;
    try {
      const result = await api<TradesResponse>(`/api/trades?period=${historyPeriod}&limit=500`);
      trades = result.trades;
    } catch (err) {
      error = `Không đọc được lịch sử: ${String(err)}`;
    } finally {
      tradesLoading = false;
    }
  }

  function choosePeriod(next: ReportPeriod): void {
    if (historyPeriod === next) return;
    historyPeriod = next;
    void loadTrades();
  }

  function stateFor(symbol: string): NonNullable<MonitorResponse['states']>[number] | undefined {
    const plan = livePlans.find((item) => item.plan.symbol === symbol);
    return monitorStates.find((state) => state.planId === plan?.id || state.symbol === symbol);
  }

  function algosFor(symbol: string): { sl: number | null; tp1: number | null; tp2: number | null } {
    const list = algos.filter((algo) => algo.symbol === symbol);
    const bySuffix = (suffix: string): typeof list[number] | undefined =>
      list.find((algo) => algo.clientAlgoId?.endsWith(`-${suffix}`));
    const sl = bySuffix('sl') ?? list.find((algo) => algo.orderType.includes('STOP'));
    const tps = list.filter((algo) => algo.orderType.includes('TAKE_PROFIT'));
    const tp1Algo = bySuffix('tp1');
    const tp2Algo = bySuffix('tp2');
    const tp1 = tp1Algo ?? (tp2Algo ? undefined : tps[0]);
    const tp2 = tp2Algo ?? (tp1Algo ? tps[1] : undefined);
    return {
      sl: sl ? Number(sl.triggerPrice) : null,
      tp1: tp1 ? Number(tp1.triggerPrice) : null,
      tp2: tp2 ? Number(tp2.triggerPrice) : null
    };
  }

  function sourceLabel(source: string): string {
    return ({ manual: 'thủ công', external: 'Binance', monitor: 'monitor', backfill: 'backfill' } as Record<string, string>)[source] ?? source;
  }

  /** A close caused by our own SL/TP was never "closed on Binance by hand". */
  function tradeSourceLabel(trade: TradeRow): string {
    if (trade.closedBy === 'algo') return 'SL/TP';
    if (trade.closedBy === 'manual') return 'thủ công';
    return sourceLabel(trade.source);
  }

  function rTitle(trade: TradeRow): string {
    const netR = trade.netR ?? null;
    const sl = trade.slAtClose ?? trade.sl;
    return `R giá ${trade.r.toFixed(2)}${netR !== null ? ` · R net ${netR.toFixed(2)}` : ''} · SL lúc đóng ${price(sl)}`;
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
        invalidate(['ops', 'overview', 'reports']);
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
    const result = await api<AlertsResponse>('/api/alerts?limit=20').catch(() => null);
    if (result) alerts = result.alerts;
    invalidate('ops');
  }

  async function ackAll(): Promise<void> {
    await api('/api/alerts/ack-all', { method: 'POST' }).catch(() => null);
    const result = await api<AlertsResponse>('/api/alerts?limit=20').catch(() => null);
    if (result) alerts = result.alerts;
    invalidate('ops');
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Vị thế</h1>
    <p class="subline">
      {positions.length} vị thế mở
      <span class="sep">·</span>
      {livePlans.length} plan đang quản lý
      <span class="sep">·</span>
      {algos.length} algo bảo vệ
      <span class="sep">·</span>
      {openOrders.length} lệnh chờ
      <span class="sep">·</span>
      <Freshness asOf={status?.data?.asOf ?? null} label="vị thế" />
    </p>
  </div>
  <div class="page-head__actions">
    <label class="chip" style="cursor:pointer;display:flex;align-items:center;gap:6px">
      <input type="checkbox" bind:checked={showInactive} /> Hiện inactive <span class="faint">Ctrl+A</span>
    </label>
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

<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px">
  <div class="tabs" role="tablist" aria-label="Mục vị thế">
    <button role="tab" aria-selected={activeTab === 'positions'} class:is-active={activeTab === 'positions'} onclick={() => (activeTab = 'positions')}>Vị thế <span class="chip">{positions.length}</span></button>
    <button role="tab" aria-selected={activeTab === 'pending'} class:is-active={activeTab === 'pending'} onclick={() => (activeTab = 'pending')}>Chờ khớp <span class="chip">{openOrders.length + allPlans.length}</span></button>
    <button role="tab" aria-selected={activeTab === 'history'} class:is-active={activeTab === 'history'} onclick={() => (activeTab = 'history')}>Lịch sử vị thế <span class="chip">{trades.length}</span></button>
    <button role="tab" aria-selected={activeTab === 'fills'} class:is-active={activeTab === 'fills'} onclick={() => (activeTab = 'fills')}>Lịch sử giao dịch <span class="chip">{fillRows.length}</span></button>
  </div>
  <label class="chip" style="display:flex;align-items:center;gap:6px">
    Hiển thị
    <select
      class="input"
      style="width:auto;height:28px;padding:0 8px"
      value={pageSize}
      onchange={(event) => setPageSize(Number(event.currentTarget.value))}
    >
      <option value={10}>10</option>
      <option value={20}>20</option>
      <option value={50}>50</option>
    </select>
    dòng
  </label>
</div>

{#if activeTab === 'positions'}
<section class="panel" style="margin-bottom:16px">
  <div class="panel__head">
    <h2 class="panel__title">1. Vị thế đang mở</h2>
    <span class="panel__meta">mark price từ exec env</span>
  </div>
  {#if loading && positions.length === 0}
    {#each Array.from({ length: 3 }) as _}<span class="skeleton skeleton--row" style="display:block"></span>{/each}
  {:else if positions.length === 0}
    <div class="empty">Không có vị thế mở trên sàn.</div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead>
          <tr>
            <th>Symbol</th><th class="num">Qty</th><th class="num">Entry</th><th class="num">Mark</th>
            <th class="num">uPnL</th><th class="num">SL</th><th class="num">TP1</th><th class="num">TP2</th><th>Đóng dự kiến</th><th>Monitor</th><th></th>
          </tr>
        </thead>
        <tbody>
          {#each pagedPositions as position (position.symbol)}
            {@const pnl = Number(position.unRealizedProfit)}
            {@const protection = algosFor(position.symbol)}
            {@const livePlan = livePlans.find((plan) => plan.plan.symbol === position.symbol)}
            <tr>
              <td class="symbol">{position.symbol}<span class="faint"> · {position.leverage}x</span></td>
              <td class="num" data-label="Qty">{Number(position.positionAmt)}</td>
              <td class="num" data-label="Entry">{price(Number(position.entryPrice))}</td>
              <td class="num" data-label="Mark">{price(Number(position.markPrice))}</td>
              <td class="num" data-label="uPnL" class:pos={pnl > 0} class:neg={pnl < 0}>{signed(pnl, 2)}</td>
              <td class="num" data-label="SL">{protection.sl === null ? '—' : price(protection.sl)}</td>
              <td class="num" data-label="TP1">{protection.tp1 === null ? '—' : price(protection.tp1)}</td>
              <td class="num" data-label="TP2">{protection.tp2 === null ? '—' : price(protection.tp2)}</td>
              <td class="dim" data-label="Đóng dự kiến">
                {#if livePlan}
                  {dateTime(livePlan.plan.timeStop)}
                  {#if livePlan.plan.timeStop > now}
                    <span class="faint"> · còn {duration(livePlan.plan.timeStop - now)}</span>
                  {:else}
                    <span class="faint"> · đã tới hạn</span>
                  {/if}
                {:else}
                  —
                {/if}
              </td>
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
    <Pager page={page.positions} {pageSize} count={positions.length} onPage={(value) => setPage('positions', value)} />
  {/if}
</section>
{:else if activeTab === 'pending'}
<section class="panel" style="margin-bottom:16px">
  <div class="panel__head">
    <h2 class="panel__title">2. Giao dịch đang chờ khớp lệnh</h2>
    <span class="panel__meta">lệnh limit trên sàn + plan chờ xác nhận</span>
  </div>

  <h3 class="panel__title" style="font-size:15px;margin:4px 0 8px">Lệnh chờ trên sàn</h3>
  {#if openOrders.length === 0}
    <div class="empty">Không có lệnh limit nào đang chờ khớp.</div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead><tr><th>Symbol</th><th>Side</th><th>Type</th><th class="num">Giá</th><th class="num">Qty</th><th class="num">Đã khớp</th><th>Trạng thái</th><th>Đặt lúc</th></tr></thead>
        <tbody>
          {#each pagedOrders as order (order.orderId)}
            <tr>
              <td class="symbol">{order.symbol}</td>
              <td data-label="Side"><span class="chip" class:chip--long={order.side === 'BUY'} class:chip--short={order.side === 'SELL'}>{order.side}</span></td>
              <td>{order.type}</td>
              <td class="num">{order.price > 0 ? price(order.price) : 'MARKET'}</td>
              <td class="num">{order.origQty}</td>
              <td class="num">{order.executedQty}</td>
              <td><span class="chip">{order.status}</span></td>
              <td class="dim">{order.time ? dateTime(order.time) : '—'}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <Pager page={page.orders} {pageSize} count={openOrders.length} onPage={(value) => setPage('orders', value)} />
  {/if}

  <h3 class="panel__title" style="font-size:15px;margin:16px 0 8px">Plan chờ vào lệnh</h3>
  {#if waitingPlans.length === 0 && inactivePlans.length === 0}
    <div class="empty">Không có plan nào đang chờ xác nhận.</div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead><tr><th>Symbol</th><th>Hướng</th><th class="num">Entry</th><th class="num">Qty</th><th class="num">Risk</th><th>Tier</th><th>Trạng thái</th><th>Hết hạn</th></tr></thead>
        <tbody>
          {#each pagedPlans as plan (plan.id)}
            <tr>
              <td class="symbol">{plan.symbol}</td>
              <td data-label="Hướng"><span class="chip" class:chip--long={plan.side === 1} class:chip--short={plan.side === -1}>{plan.side === 1 ? 'LONG' : 'SHORT'}</span></td>
              <td class="num">{price(plan.entry)}</td>
              <td class="num">{plan.qty}</td>
              <td class="num">{pct(plan.riskPct, 2)}</td>
              <td>{plan.tier ?? '—'}{#if plan.horizonHours}<span class="faint"> · {plan.horizonHours}h</span>{/if}</td>
              <td><span class="chip" class:chip--ok={plan.status === 'NEW'} class:chip--warn={plan.status !== 'NEW'}>{plan.status}</span></td>
              <td class="dim">{dateTime(plan.expiresAt)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <Pager page={page.plans} {pageSize} count={allPlans.length} onPage={(value) => setPage('plans', value)} />
  {/if}
</section>
{:else if activeTab === 'history'}
<section class="panel" style="margin-bottom:16px">
  <div class="panel__head">
    <h2 class="panel__title">3. Lịch sử vị thế</h2>
    <div class="tabs" role="tablist" aria-label="Khoảng thời gian lịch sử vị thế">
      {#each periods as item}
        <button role="tab" aria-selected={historyPeriod === item.id} class:is-active={historyPeriod === item.id} onclick={() => choosePeriod(item.id)}>{item.label}</button>
      {/each}
    </div>
  </div>
  {#if tradesLoading}
    {#each Array.from({ length: 3 }) as _}<span class="skeleton skeleton--row" style="display:block"></span>{/each}
  {:else if trades.length === 0}
    <div class="empty">Chưa có vị thế đóng trong khoảng này.</div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead><tr><th>Đóng lúc</th><th>Symbol</th><th>Hướng</th><th class="num">Entry</th><th class="num">Exit</th><th class="num">Qty</th><th class="num">Net PnL</th><th class="num">R</th><th>Lý do</th><th>Nguồn</th></tr></thead>
        <tbody>
          {#each pagedHistory as trade (trade.id)}
            {@const net = trade.netPnlUsdt ?? trade.pnlUsdt}
            <tr>
              <td class="dim" data-label="Đóng lúc">{dateTime(trade.closedAt)}</td>
              <td class="symbol">{trade.symbol}</td>
              <td data-label="Hướng"><span class="chip" class:chip--long={trade.side === 'LONG'} class:chip--short={trade.side === 'SHORT'}>{trade.side}</span></td>
              <td class="num" data-label="Entry">{price(trade.entry)}</td>
              <td class="num" data-label="Exit">{price(trade.exit)}</td>
              <td class="num" data-label="Qty">{trade.qty}</td>
              <td class="num" data-label="Net PnL" class:pos={(net ?? 0) > 0} class:neg={(net ?? 0) < 0}>{money(net)}</td>
              <td class="num" data-label="R" title={rTitle(trade)}>{trade.r.toFixed(2)}</td>
              <td data-label="Lý do">{trade.reason}</td>
              <td data-label="Nguồn"><span class="chip">{tradeSourceLabel(trade)}</span></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <Pager page={page.history} {pageSize} count={historyRows.length} onPage={(value) => setPage('history', value)} />
  {/if}
</section>
{:else if activeTab === 'fills'}
<section class="panel" style="margin-bottom:16px">
  <div class="panel__head">
    <h2 class="panel__title">4. Lịch sử giao dịch</h2>
    <span class="panel__meta">fill thật từ Binance · {fillRows.length} fill</span>
  </div>
  {#if fillRows.length === 0}
    <div class="empty">Chưa có fill nào từ các lệnh đã đóng trong khoảng này.</div>
  {:else}
    <div class="table-wrap">
      <table class="table table--responsive">
        <thead><tr><th>Thời gian</th><th>Symbol</th><th>Vai trò</th><th>Side</th><th class="num">Giá</th><th class="num">Qty</th><th class="num">PnL</th><th class="num">Phí</th></tr></thead>
        <tbody>
          {#each pagedFills as fill (fill.id + '-' + fill.tradeId + '-' + fill.time)}
            <tr>
              <td class="dim" data-label="Thời gian">{dateTime(fill.time)}</td>
              <td class="symbol">{fill.symbol}</td>
              <td data-label="Vai trò"><span class="chip" class:chip--ok={fill.role === 'Vào'} class:chip--warn={fill.role === 'Thoát'}>{fill.role}</span></td>
              <td>{fill.side}</td>
              <td class="num" data-label="Giá">{price(fill.price)}</td>
              <td class="num" data-label="Qty">{fill.qty}</td>
              <td class="num" data-label="PnL" class:pos={fill.realizedPnl > 0} class:neg={fill.realizedPnl < 0}>{fill.realizedPnl === 0 ? '—' : signed(fill.realizedPnl, 2)}</td>
              <td class="num" data-label="Phí">{money(fill.commission, 4)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <Pager page={page.fills} {pageSize} count={fillRows.length} onPage={(value) => setPage('fills', value)} />
  {/if}
</section>
{/if}

<section class="panel">
  <div class="panel__head">
    <h2 class="panel__title">Alert</h2>
    <span class="panel__meta">{alerts.filter((alert) => !alert.ackAt).length} chờ</span>
  </div>
  <AlertsList alerts={alerts.filter((alert) => !alert.ackAt)} onAck={ack} onAckAll={ackAll} empty="Không có alert chờ." />
  {#if algos.length > 0}
    <div class="track-legend" style="margin-top:12px">
      <span>Algo đang bảo vệ <strong>{algos.length}</strong></span>
      <span>{algos.filter((algo) => algo.orderType.includes('STOP')).length} SL · {algos.filter((algo) => algo.orderType.includes('TAKE_PROFIT')).length} TP</span>
    </div>
  {/if}
</section>
