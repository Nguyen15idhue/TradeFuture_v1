<script lang="ts">
  import { api } from '../lib/api';
  import { invalidate } from '../lib/refresh';
  import { money, pct, price } from '../lib/format';
  import type { Navigate } from '../lib/nav';
  import type { PlanResponse } from '../lib/types';
  import Icon from '../components/Icon.svelte';

  interface Props {
    navigate: Navigate;
    version: number;
    symbol: string;
    horizon: number;
    side: 1 | -1;
    plan: PlanResponse | null;
  }
  const { navigate, version, symbol, horizon, side, plan }: Props = $props();

  type Phase = 'idle' | 'armed' | 'entering' | 'done' | 'error';

  let phase = $state<Phase>('idle');
  let armedUntil = $state(0);
  let now = $state(Date.now());
  let result = $state<{ ok: boolean; code?: string; reply: string; planId?: string; price?: number; status?: string } | null>(null);

  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  $effect(() => {
    version;
    phase = 'idle';
    armedUntil = 0;
    result = null;
  });

  const view = $derived(plan?.ok ? plan.data?.plan ?? null : null);
  const expiresAt = $derived(plan?.data?.expiresAt ?? view?.expiresAt ?? 0);
  const expired = $derived(expiresAt > 0 && now >= expiresAt);
  const armed = $derived(phase === 'armed' && now < armedUntil);
  const armedLeft = $derived(Math.max(0, Math.ceil((armedUntil - now) / 1000)));
  const ttlLeft = $derived(expiresAt > 0 ? Math.max(0, expiresAt - now) : 0);

  function arm(): void {
    if (phase === 'armed' && now < armedUntil) {
      void enter();
      return;
    }
    phase = 'armed';
    armedUntil = Date.now() + 5000;
  }

  async function enter(): Promise<void> {
    if (!plan?.data?.planId) {
      phase = 'error';
      result = { ok: false, code: 'PLAN_ID_MISSING', reply: 'Thiếu planId — hãy đánh giá lại ở trang symbol.' };
      return;
    }
    phase = 'entering';
    try {
      const response = await api<{ ok: boolean; code?: string; reply: string; data?: { planId?: string; price?: number; status?: string } }>('/api/enter', {
        method: 'POST',
        body: JSON.stringify({ planId: plan.data.planId })
      });
      result = { ok: response.ok, code: response.code, reply: response.reply, planId: response.data?.planId, price: response.data?.price, status: response.data?.status };
      phase = response.ok ? 'done' : 'error';
      if (response.ok) invalidate(['positions', 'ops', 'overview', 'reports']);
    } catch (error) {
      result = { ok: false, code: 'API_ERROR', reply: String(error) };
      phase = 'error';
    }
  }
</script>

<div>
  <button class="back" onclick={() => navigate('symbol', { symbol, horizon, side })}>
    <Icon name="back" size={15} /> {symbol}
  </button>
</div>

<div class="page-head">
  <div class="page-head__text">
    <h1>Ticket xác nhận</h1>
    <p class="subline">
      {symbol} · {horizon}h · {side === 1 ? 'LONG' : 'SHORT'}
      {#if view}
        <span class="sep">·</span> plan <span class="mono">{plan?.data?.planId ?? '—'}</span>
      {/if}
    </p>
  </div>
  <div class="page-head__actions">
    {#if phase === 'done'}
      <span class="chip chip--ok">Đã vào lệnh</span>
    {:else if expired}
      <span class="chip chip--warn">Hết hạn</span>
    {:else}
      <span class="chip">{ttlLeft > 0 ? `TTL ${Math.ceil(ttlLeft / 1000)}s` : 'TTL —'}</span>
    {/if}
  </div>
</div>

{#if !view}
  <section class="panel">
    <div class="empty">
      Không có plan hợp lệ trong phiên này. Quay lại symbol để đánh giá plan trước.
      <div style="margin-top:12px">
        <button class="btn" onclick={() => navigate('symbol', { symbol, horizon, side })}>Về {symbol}</button>
      </div>
    </div>
  </section>
{:else}
  <div class="grid-2">
    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Thông số lệnh</h2>
        <span class="panel__meta">{view.probe ? 'probe' : 'rule v' + view.ruleVersion}</span>
      </div>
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
      <div class="track-legend" style="margin-top:14px">
        <span>Risk USDT <strong>{money(view.riskUsdt, 2)}</strong></span>
        <span>Margin <strong>{money(view.margin, 2)}</strong></span>
        <span>Ruleset <strong>{view.ruleset.join('+')}</strong></span>
      </div>
      <div class="track-legend" style="margin-top:8px">
        <span>Time stop <strong>{new Date(view.timeStop).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</strong></span>
        <span>Plan hết hạn <strong>{new Date(view.expiresAt).toLocaleTimeString('vi-VN')}</strong></span>
      </div>
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2 class="panel__title">Xác nhận 2 bước</h2>
      </div>

      {#if phase === 'done' && result}
        <div class="notice" style="border-color:var(--pill-positive-ink);background:var(--pill-positive-bg);color:var(--pill-positive-ink)">
          {result.reply}
        </div>
        <div class="panel__foot">
          <button class="btn" onclick={() => navigate('positions')}>Xem vị thế</button>
        </div>
      {:else if phase === 'error' && result}
        <div class="error-line">{result.code}: {result.reply}</div>
        <div class="panel__foot">
          <button class="btn" onclick={() => { phase = 'idle'; result = null; }}>Thử lại</button>
        </div>
      {:else}
        <p class="faint" style="font-size:var(--fs-small);margin-bottom:14px">
          Kiểm tra entry/SL/TP và risk. Bấm lần 1 để khoá xác nhận trong 5 giây, bấm lần 2 để gửi.
          Hết TTL 5 phút thì plan tự huỷ.
        </p>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button
            class="btn btn--primary"
            class:btn--armed={armed}
            onclick={arm}
            disabled={phase === 'entering' || expired || !plan?.data?.planId}
          >
            {#if phase === 'entering'}
              Đang gửi…
            {:else if armed}
              Nhấn lần nữa để xác nhận ({armedLeft}s)
            {:else if expired}
              Plan đã hết hạn
            {:else}
              Xác nhận vào lệnh
            {/if}
          </button>
          {#if phase === 'armed'}
            <button class="btn btn--ghost btn--sm" onclick={() => (phase = 'idle')}>Huỷ</button>
          {/if}
        </div>
        {#if expired}
          <div class="notice" style="margin-top:14px">
            Plan đã quá TTL. Không thể enter; quay lại {symbol} để tạo plan mới.
          </div>
        {/if}
      {/if}
    </section>
  </div>

  {#if plan?.data?.gates?.length}
    <section class="panel" style="margin-top:24px">
      <div class="panel__head">
        <h2 class="panel__title">Gate đã pass</h2>
        <span class="panel__meta">{plan.data.gates.filter((gate) => gate.pass).length}/{plan.data.gates.length}</span>
      </div>
      <ul class="gate-list">
        {#each plan.data.gates as gate}
          <li class:pass={gate.pass} class:fail={!gate.pass}>{gate.id}</li>
        {/each}
      </ul>
    </section>
  {/if}
{/if}
