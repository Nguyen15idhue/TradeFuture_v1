<script lang="ts">
  import type { Bar } from '../lib/types';
  import { price } from '../lib/format';

  interface Props {
    bars: Bar[];
    height?: number;
  }
  const { bars, height = 260 }: Props = $props();

  const W = 820;
  const pad = { top: 14, right: 12, bottom: 26, left: 56 };
  let hover = $state<number | null>(null);
  let wrap: HTMLDivElement | undefined = $state();

  const points = $derived(bars.map((bar) => bar.c));
  const min = $derived(Math.min(...points));
  const max = $derived(Math.max(...points));
  const span = $derived(max - min || Math.max(max * 0.01, 0.000001));

  const niceStep = (raw: number): number => {
    if (!(raw > 0)) return 1;
    const power = 10 ** Math.floor(Math.log10(raw));
    const norm = raw / power;
    const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
    return step * power;
  };

  const step = $derived(niceStep(span / 4));
  const chartMin = $derived(Math.floor(min / step) * step);
  const chartSpan = $derived(Math.ceil(max / step) * step - chartMin || step);
  const ticks = $derived(
    Array.from({ length: Math.round(chartSpan / step) + 1 }, (_, index) => chartMin + index * step)
  );

  const innerW = $derived(W - pad.left - pad.right);
  const innerH = $derived(height - pad.top - pad.bottom);

  const x = (index: number): number => pad.left + (points.length <= 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
  const y = (value: number): number => pad.top + (1 - (value - chartMin) / chartSpan) * innerH;

  const line = $derived(points.map((value, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(2)},${y(value).toFixed(2)}`).join(' '));
  const area = $derived(`${line} L${x(points.length - 1).toFixed(2)},${(height - pad.bottom).toFixed(2)} L${x(0).toFixed(2)},${(height - pad.bottom).toFixed(2)} Z`);

  const labels = $derived(
    [0, Math.floor((bars.length - 1) / 3), Math.floor(((bars.length - 1) * 2) / 3), bars.length - 1]
      .filter((index, position, list) => index >= 0 && list.indexOf(index) === position)
      .map((index) => ({ index, text: new Date(bars[index]!.t).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' }) }))
  );

  function move(event: PointerEvent): void {
    if (!wrap || points.length === 0) return;
    const rect = wrap.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const svgX = ratio * W;
    const t = (svgX - pad.left) / innerW;
    hover = Math.max(0, Math.min(points.length - 1, Math.round(t * (points.length - 1))));
  }
</script>

{#if points.length < 2}
  <div class="chart__empty">Chưa đủ dữ liệu nến để vẽ.</div>
{:else}
  <div
    class="chart"
    bind:this={wrap}
    role="img"
    aria-label={`Biểu đồ giá đóng cửa ${points.length} nến, từ ${price(min)} đến ${price(max)}`}
    onpointermove={move}
    onpointerleave={() => (hover = null)}
  >
    <svg viewBox={`0 0 ${W} ${height}`}>
      {#each ticks as tick}
        <line x1={pad.left} x2={W - pad.right} y1={y(tick)} y2={y(tick)} stroke="var(--grid)" stroke-width="1" />
        <text x={pad.left - 8} y={y(tick) + 4} text-anchor="end" fill="var(--faint)" font-size="11">{price(tick)}</text>
      {/each}
      <path d={area} fill="var(--accent)" opacity="0.08" />
      <path d={line} fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" />
      {#each labels as label}
        <text x={x(label.index)} y={height - 8} text-anchor="middle" fill="var(--faint)" font-size="11">{label.text}</text>
      {/each}
      {#if hover !== null}
        <line x1={x(hover)} x2={x(hover)} y1={pad.top} y2={height - pad.bottom} stroke="var(--control)" stroke-width="1" />
        <circle cx={x(hover)} cy={y(points[hover]!)} r="4" fill="var(--accent)" stroke="var(--surface)" stroke-width="2" />
      {/if}
    </svg>
    {#if hover !== null}
      <div class="chart__tip" style={`left:${Math.min(92, (x(hover) / W) * 100)}%;top:8px`}>
        {new Date(bars[hover]!.t).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {price(points[hover])}
      </div>
    {/if}
  </div>
{/if}
