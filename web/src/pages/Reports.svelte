<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import { dateTime, duration, money, pct, price, signed } from '../lib/format';
  import type { ReportPeriod, ReportResponse } from '../lib/types';
  import Icon from '../components/Icon.svelte';

  const periods: Array<{ id: ReportPeriod; label: string }> = [
    { id: 'day', label: '24 giờ' },
    { id: 'week', label: '7 ngày' },
    { id: 'month', label: '30 ngày' },
    { id: '3m', label: '3 tháng' },
    { id: '6m', label: '6 tháng' },
    { id: '1y', label: '1 năm' }
  ];

  let period = $state<ReportPeriod>('month');
  let report = $state<ReportResponse | null>(null);
  let loading = $state(true);
  let error = $state('');

  async function load(): Promise<void> {
    loading = true;
    error = '';
    try {
      report = await api<ReportResponse>(`/api/reports?period=${period}`);
    } catch (err) {
      error = `Không đọc được báo cáo: ${String(err)}`;
    } finally {
      loading = false;
    }
  }

  function choose(next: ReportPeriod): void {
    if (period === next) return;
    period = next;
    void load();
  }

  onMount(() => { void load(); });

  const metrics = $derived(report?.metrics ?? null);
  const curve = $derived(report?.equityCurve ?? []);
  const daily = $derived((report?.daily ?? []).slice(-60));
  const recent = $derived([...(report?.trades ?? [])].slice(-20).reverse());

  const chart = $derived.by(() => {
    if (curve.length === 0) return null;
    const w = 760;
    const h = 220;
    const pad = 30;
    const values = curve.map((point) => point.cum);
    let min = Math.min(0, ...values);
    let max = Math.max(0, ...values);
    if (max - min < 1e-9) { max += 1; min -= 1; }
    const x = (index: number): number => pad + (curve.length === 1 ? 0.5 : index / (curve.length - 1)) * (w - pad * 2);
    const y = (value: number): number => h - pad - ((value - min) / (max - min)) * (h - pad * 2);
    const line = curve.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point.cum).toFixed(1)}`).join(' ');
    const area = `${line} L${x(curve.length - 1).toFixed(1)},${h - pad} L${x(0).toFixed(1)},${h - pad} Z`;
    return { w, h, pad, line, area, zeroY: y(0), min, max, last: curve[curve.length - 1]! };
  });

  const bars = $derived.by(() => {
    if (daily.length === 0) return null;
    const w = 760;
    const h = 180;
    const pad = 26;
    const values = daily.map((point) => point.net);
    let min = Math.min(0, ...values);
    let max = Math.max(0, ...values);
    if (max - min < 1e-9) { max += 1; min -= 1; }
    const zeroY = h - pad - ((0 - min) / (max - min)) * (h - pad * 2);
    const width = (w - pad * 2) / daily.length;
    const items = daily.map((point, index) => {
      const y = h - pad - ((point.net - min) / (max - min)) * (h - pad * 2);
      return {
        x: pad + index * width + 1,
        y: Math.min(y, zeroY),
        height: Math.max(1, Math.abs(zeroY - y)),
        width: Math.max(1, width - 2),
        net: point.net,
        date: point.date
      };
    });
    return { w, h, pad, zeroY, items };
  });

  const pf = $derived(metrics ? (metrics.profitFactor === null ? '∞' : metrics.profitFactor.toFixed(2)) : '—');
  const dateShort = (ts: number): string => new Date(ts).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Báo cáo hiệu suất</h1>
    <p class="subline">
      {metrics?.n ?? 0} lệnh đã đóng
      <span class="sep">·</span>
      equity {money(report?.equity ?? 4855, 0)}
      <span class="sep">·</span>
      cửa sổ {periods.find((item) => item.id === period)?.label ?? period}
    </p>
  </div>
  <div class="page-head__actions">
    <button class="btn" onclick={() => void load()}><Icon name="refresh" size={15} /> Làm mới</button>
  </div>
</div>

<div class="tabs" role="tablist" aria-label="Khoảng thời gian" style="margin-bottom:16px">
  {#each periods as item}
    <button role="tab" aria-selected={period === item.id} class:is-active={period === item.id} onclick={() => choose(item.id)}>{item.label}</button>
  {/each}
</div>

{#if error}
  <div class="error-line" style="margin-bottom:14px">{error}</div>
{/if}

{#if loading && !report}
  <div class="kpi-strip">
    {#each Array.from({ length: 4 }) as _}<div class="kpi"><span class="skeleton skeleton--row" style="display:block"></span></div>{/each}
  </div>
{:else if metrics}
  <div class="kpi-strip">
    <div class="kpi kpi--lead">
      <span class="kpi__label">Net PnL</span>
      <span class="kpi__value" class:pos={metrics.netPnl > 0} class:neg={metrics.netPnl < 0}>{money(metrics.netPnl)}</span>
      <span class="kpi__note">ROI {signed(metrics.roiPct, 2)}% · {metrics.n} lệnh</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">Win rate</span>
      <span class="kpi__value">{pct(metrics.winRate * 100, 1)}</span>
      <span class="kpi__note">{metrics.wins} thắng · {metrics.losses} thua · {metrics.breakeven} hòa</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">Profit factor</span>
      <span class="kpi__value">{pf}</span>
      <span class="kpi__note">gross {money(metrics.grossProfit)} / {money(metrics.grossLoss)}</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">Sharpe</span>
      <span class="kpi__value">{metrics.sharpe.toFixed(2)}</span>
      <span class="kpi__note">avgR {metrics.avgR.toFixed(2)} · expectancy {metrics.expectancyR.toFixed(2)}R</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">Max drawdown</span>
      <span class="kpi__value" class:neg={metrics.mddUsdt > 0}>{metrics.mddUsdt > 0 ? `−${money(metrics.mddUsdt)}` : money(0)}</span>
      <span class="kpi__note">{pct(metrics.mddPct, 2)} equity · best {money(metrics.bestTrade)}</span>
    </div>
    <div class="kpi">
      <span class="kpi__label">Chất lượng</span>
      <span class="kpi__value">{pct(metrics.tp1HitRate * 100, 0)}</span>
      <span class="kpi__note">TP1 hit · SL {pct(metrics.slRate * 100, 0)} · giữ TB {duration(metrics.avgHoldMs)}</span>
    </div>
  </div>

  <div class="grid-2">
    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Equity curve</h2>
        <span class="panel__meta">luỹ kế net PnL · {curve.length} lệnh</span>
      </div>
      {#if chart}
        <svg viewBox={`0 0 ${chart.w} ${chart.h}`} style="width:100%;height:auto" role="img" aria-label="Equity curve">
          <line x1={chart.pad} y1={chart.zeroY} x2={chart.w - chart.pad} y2={chart.zeroY} stroke="var(--grid)" stroke-dasharray="3 3" />
          <path d={chart.area} fill="color-mix(in srgb, var(--accent) 12%, transparent)" />
          <path d={chart.line} fill="none" stroke="var(--chart-line)" stroke-width="2" stroke-linejoin="round" />
          <circle cx={chart.w - chart.pad} cy={chart.h - chart.pad - ((chart.last.cum - chart.min) / (chart.max - chart.min)) * (chart.h - chart.pad * 2)} r="3" fill="var(--accent)" />
          <text x={chart.pad} y={chart.h - 8} font-size="11" fill="var(--faint)">{dateShort(curve[0]?.ts ?? 0)}</text>
          <text x={chart.w - chart.pad} y={chart.h - 8} font-size="11" text-anchor="end" fill="var(--faint)">{dateShort(curve[curve.length - 1]?.ts ?? 0)}</text>
          <text x={chart.w - chart.pad} y={chart.pad} font-size="11" text-anchor="end" fill="var(--muted)">{money(chart.last.cum)}</text>
        </svg>
      {:else}
        <div class="empty">Chưa có lệnh đóng trong khoảng này.</div>
      {/if}
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">PnL theo ngày</h2>
        <span class="panel__meta">{daily.length} ngày có giao dịch</span>
      </div>
      {#if bars}
        <svg viewBox={`0 0 ${bars.w} ${bars.h}`} style="width:100%;height:auto" role="img" aria-label="PnL theo ngày">
          <line x1={bars.pad} y1={bars.zeroY} x2={bars.w - bars.pad} y2={bars.zeroY} stroke="var(--grid)" />
          {#each bars.items as bar}
            <rect x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx="1" fill={bar.net >= 0 ? 'var(--positive)' : 'var(--negative)'} opacity="0.85">
              <title>{bar.date}: {money(bar.net)}</title>
            </rect>
          {/each}
          <text x={bars.pad} y={bars.h - 8} font-size="11" fill="var(--faint)">{daily[0]?.date ?? ''}</text>
          <text x={bars.w - bars.pad} y={bars.h - 8} font-size="11" text-anchor="end" fill="var(--faint)">{daily[daily.length - 1]?.date ?? ''}</text>
        </svg>
      {:else}
        <div class="empty">Chưa có PnL theo ngày.</div>
      {/if}
    </section>
  </div>

  <div class="grid-2" style="margin-top:16px">
    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Theo symbol</h2>
        <span class="panel__meta">net PnL</span>
      </div>
      {#if report && report.bySymbol.length > 0}
        <div class="table-wrap">
          <table class="table table--responsive">
            <thead><tr><th>Symbol</th><th class="num">Lệnh</th><th class="num">Win</th><th class="num">Net</th></tr></thead>
            <tbody>
              {#each report.bySymbol as row}
                <tr>
                  <td class="symbol">{row.symbol}</td>
                  <td class="num">{row.n}</td>
                  <td class="num">{pct(row.winRate * 100, 0)}</td>
                  <td class="num" class:pos={row.net > 0} class:neg={row.net < 0}>{money(row.net)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <div class="empty">Chưa có dữ liệu.</div>
      {/if}
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Theo lý do đóng</h2>
        <span class="panel__meta">phân bố lệnh</span>
      </div>
      {#if report && report.byReason.length > 0}
        <div class="table-wrap">
          <table class="table table--responsive">
            <thead><tr><th>Lý do</th><th class="num">Lệnh</th><th class="num">Net</th></tr></thead>
            <tbody>
              {#each report.byReason as row}
                <tr>
                  <td>{row.reason}</td>
                  <td class="num">{row.n}</td>
                  <td class="num" class:pos={row.net > 0} class:neg={row.net < 0}>{money(row.net)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <div class="empty">Chưa có dữ liệu.</div>
      {/if}
    </section>
  </div>

  <section class="panel" style="margin-top:16px">
    <div class="panel__head">
      <h2 class="panel__title">Lệnh gần nhất</h2>
      <span class="panel__meta">20 lệnh mới nhất trong cửa sổ</span>
    </div>
    {#if recent.length > 0}
      <div class="table-wrap">
        <table class="table table--responsive">
          <thead><tr><th>Đóng lúc</th><th>Symbol</th><th>Hướng</th><th class="num">Entry</th><th class="num">Exit</th><th class="num">Net</th><th class="num">R</th><th>Lý do</th></tr></thead>
          <tbody>
            {#each recent as trade (trade.id)}
              <tr>
                <td class="dim" data-label="Đóng lúc">{dateTime(trade.closedAt)}</td>
                <td class="symbol">{trade.symbol}</td>
                <td data-label="Hướng"><span class="chip" class:chip--long={trade.side === 'LONG'} class:chip--short={trade.side === 'SHORT'}>{trade.side}</span></td>
                <td class="num" data-label="Entry">{price(trade.entry)}</td>
                <td class="num" data-label="Exit">{price(trade.exit)}</td>
                <td class="num" data-label="Net" class:pos={(trade.netPnlUsdt ?? 0) > 0} class:neg={(trade.netPnlUsdt ?? 0) < 0}>{money(trade.netPnlUsdt)}</td>
                <td class="num" data-label="R">{trade.r.toFixed(2)}</td>
                <td data-label="Lý do">{trade.reason}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <div class="empty">Chưa có lệnh đóng.</div>
    {/if}
  </section>
{/if}
