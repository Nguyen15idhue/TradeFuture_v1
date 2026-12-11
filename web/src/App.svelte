<script lang="ts">
  import { onMount } from 'svelte';
  import { api, setControlToken } from './lib/api';
  import { startStream, stopStream, restartStream, subscribeStatus, subscribeStream, getStreamStatus, type StreamStatus, type StreamSnapshot, type ScanView } from './lib/stream';
  import { invalidate } from './lib/refresh';
  import { parseRoute, pushRoute } from './lib/router';
  import type { PageId } from './lib/types';
  import type { NavTarget, Navigate } from './lib/nav';
  import type { PlanResponse } from './lib/types';
  import Icon from './components/Icon.svelte';
  import Overview from './pages/Overview.svelte';
  import Scan from './pages/Scan.svelte';
  import SymbolPage from './pages/Symbol.svelte';
  import Ticket from './pages/Ticket.svelte';
  import Positions from './pages/Positions.svelte';
  import Reports from './pages/Reports.svelte';
  import Logs from './pages/Logs.svelte';
  import Ops from './pages/Ops.svelte';
  import Settings from './pages/Settings.svelte';
  import Copilot from './pages/Copilot.svelte';
  import Login from './pages/Login.svelte';

  type NavItem = { id: PageId; label: string; short: string; icon: string };

  const mainNav: NavItem[] = [
    { id: 'overview', label: 'Tổng quan', short: 'Tổng', icon: 'overview' },
    { id: 'scan', label: 'Quét', short: 'Quét', icon: 'scan' },
    { id: 'positions', label: 'Vị thế', short: 'Vị thế', icon: 'positions' },
    { id: 'reports', label: 'Báo cáo', short: 'Báo cáo', icon: 'chart' }
  ];

  const utilityNav: NavItem[] = [
    { id: 'copilot', label: 'Copilot', short: 'Copilot', icon: 'copilot' },
    { id: 'logs', label: 'Log hệ thống', short: 'Log', icon: 'journal' },
    { id: 'ops', label: 'Vận hành', short: 'Ops', icon: 'ops' },
    { id: 'settings', label: 'Cài đặt', short: 'Cài đặt', icon: 'settings' }
  ];

  const titles: Record<PageId, string> = {
    overview: 'Tổng quan',
    scan: 'Quét thị trường',
    symbol: 'Chi tiết symbol',
    ticket: 'Ticket xác nhận',
    positions: 'Vị thế',
    reports: 'Báo cáo hiệu suất',
    logs: 'Log hệ thống',
    ops: 'Vận hành',
    settings: 'Cài đặt',
    copilot: 'Copilot'
  };

  let page = $state<PageId>('overview');
  let symbol = $state('BTCUSDT');
  let horizon = $state(8);
  let side = $state<1 | -1>(1);
  let plan = $state<PlanResponse | null>(null);
  let version = $state(0);
  let theme = $state<'light' | 'dark'>('light');
  let authChecked = $state(false);
  let authenticated = $state(false);
  let streamStatus = $state<StreamStatus>(getStreamStatus());
  let scanView = $state<ScanView | null>(null);

  const scanPct = $derived(
    scanView && scanView.total > 0 ? Math.min(100, Math.round((scanView.scanned / scanView.total) * 100)) : 0
  );
  const scanEta = $derived(scanView?.etaMs ? Math.max(0, Math.ceil(scanView.etaMs / 1000)) : null);

  const restoreRoute = (): void => {
    const route = parseRoute(window.location.href);
    page = route.page;
    if (route.symbol) symbol = route.symbol;
    if (route.horizon) horizon = route.horizon;
    if (route.side) side = route.side;
    if (page === 'ticket') {
      const saved = sessionStorage.getItem('copilot.ticketPlan');
      if (saved) {
        try { plan = JSON.parse(saved) as PlanResponse; } catch { plan = null; }
      }
    }
  };

  async function checkAuth(): Promise<void> {
    try {
      const me = await api<{ authenticated: boolean }>('/api/auth/me');
      authenticated = me.authenticated;
      if (me.authenticated) startStream();
    } catch {
      authenticated = false;
    } finally {
      authChecked = true;
    }
  }

  function onLogin(): void {
    authenticated = true;
    authChecked = true;
    restartStream();
  }

  onMount(() => {
    const stored = localStorage.getItem('copilot.theme');
    if (stored === 'dark') theme = 'dark';
    restoreRoute();
    const onPopState = (): void => restoreRoute();
    window.addEventListener('popstate', onPopState);
    const onUnauthorized = (): void => {
      authenticated = false;
      stopStream();
    };
    window.addEventListener('copilot:unauthorized', onUnauthorized);
    void checkAuth();
    const unsubscribeStatus = subscribeStatus((next) => {
      streamStatus = next;
      if (next === 'unauthorized') authenticated = false;
    });
    let lastPositions = '';
    let lastSlow = -1;
    const noteSlow = (version: unknown): void => {
      if (typeof version !== 'number' || version === lastSlow) return;
      lastSlow = version;
      invalidate(['scan', 'overview', 'symbol']);
    };
    const unsubscribeStream = subscribeStream((message) => {
      if (message.type === 'alert') invalidate(['overview', 'positions', 'ops', 'reports']);
      if (message.type === 'ready') {
        const ready = message.data as { scan?: ScanView };
        if (ready.scan) scanView = ready.scan;
      }
      if (message.type === 'scan') {
        const next = message.data as ScanView;
        scanView = next;
        // A finished sweep changes every scan-dependent view; the server cache
        // is already warm, so these refetches are instant.
        if (next.phase === 'done') invalidate(['scan', 'overview']);
      }
      if (message.type === 'snapshot') {
        const snapshot = message.data as StreamSnapshot;
        if (snapshot.scan) scanView = snapshot.scan;
        noteSlow(snapshot.slowVersion);
        const positions = JSON.stringify(snapshot.positions);
        if (positions !== lastPositions) {
          lastPositions = positions;
          invalidate(['positions']);
        }
      }
      if (message.type === 'heartbeat') {
        noteSlow((message.data as { slowVersion?: number }).slowVersion);
      }
    });
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('copilot:unauthorized', onUnauthorized);
      unsubscribeStatus();
      unsubscribeStream();
      stopStream();
    };
  });

  $effect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('copilot.theme', theme);
  });

  const activeNav = $derived<PageId>(
    page === 'symbol' || page === 'ticket' ? 'scan' : page
  );

  function navigate(next: string, target?: NavTarget): void {
    if (target?.symbol) symbol = target.symbol.toUpperCase();
    if (target?.horizon) horizon = target.horizon;
    if (target?.side) side = target.side;
    if (next === 'ticket' && target?.plan) {
      plan = target.plan as PlanResponse;
      try { sessionStorage.setItem('copilot.ticketPlan', JSON.stringify(plan)); } catch { /* storage unavailable */ }
    }
    page = next as PageId;
    pushRoute({ page, symbol, horizon, side });
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }

  function bumpVersion(): void {
    version += 1;
    restartStream();
  }

  async function logout(): Promise<void> {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    setControlToken('');
    authenticated = false;
    stopStream();
  }
</script>

<svelte:head>
  <title>{titles[page]} · Market Copilot</title>
</svelte:head>

{#if !authChecked}
  <div style="min-height:100vh;display:grid;place-items:center;color:var(--muted)">Đang kiểm tra đăng nhập…</div>
{:else if !authenticated}
  <Login onSuccess={onLogin} />
{:else}
<div class="shell">
  <aside class="rail" aria-label="Điều hướng chính">
    <div class="rail__brand" role="img" aria-label="Market Copilot">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
        <path d="M3 20h18" />
        <path d="M5 16V9" />
        <path d="M9 16V5" />
        <path d="M13 16v-4" />
        <path d="M17 16V7" />
        <circle cx="5" cy="7" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="9" cy="4" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="17" cy="5" r="1.2" fill="currentColor" stroke="none" />
      </svg>
    </div>

    <nav class="rail__group">
      {#each mainNav as item (item.id)}
        <button
          class="rail__item"
          class:is-active={activeNav === item.id}
          data-label={item.label}
          aria-label={item.label}
          aria-current={activeNav === item.id ? 'page' : undefined}
          onclick={() => navigate(item.id)}
        >
          <Icon name={item.icon} />
          <span class="rail__label">{item.short}</span>
        </button>
      {/each}
    </nav>

    <nav class="rail__group bottom">
      {#each utilityNav as item (item.id)}
        <button
          class="rail__item"
          class:is-active={activeNav === item.id}
          data-label={item.label}
          aria-label={item.label}
          aria-current={activeNav === item.id ? 'page' : undefined}
          onclick={() => navigate(item.id)}
        >
          <Icon name={item.icon} />
          <span class="rail__label">{item.short}</span>
        </button>
      {/each}
      <button
        class="rail__item"
        data-label={theme === 'dark' ? 'Chuyển sang nền sáng' : 'Chuyển sang nền tối'}
        aria-label={theme === 'dark' ? 'Chuyển sang nền sáng' : 'Chuyển sang nền tối'}
        onclick={() => (theme = theme === 'dark' ? 'light' : 'dark')}
      >
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        <span class="rail__label">{theme === 'dark' ? 'Sáng' : 'Tối'}</span>
      </button>
      <button class="rail__item" data-label="Đăng xuất" aria-label="Đăng xuất" onclick={() => void logout()}>
        <Icon name="power" />
        <span class="rail__label">Thoát</span>
      </button>
    </nav>
  </aside>

  <main class="canvas">
    {#if scanView?.phase === 'running'}
      <div class="scan-live" role="status" aria-live="polite">
        <span class="scan-live__dot" aria-hidden="true"></span>
        <span class="scan-live__text">
          Đang quét <strong>{scanView.scanned}</strong>/{scanView.total || '…'} symbol
          {#if scanView.failed > 0}<span class="faint"> · {scanView.failed} lỗi</span>{/if}
        </span>
        <span class="scan-live__meta mono">
          {scanPct}%{#if scanView.ratePerSec > 0} · {scanView.ratePerSec}/s{/if}{#if scanEta !== null} · còn ~{scanEta}s{/if}
        </span>
        <span class="scan-live__bar"><i style={`width:${scanPct}%`}></i></span>
      </div>
    {:else if scanView?.phase === 'error'}
      <div class="error-line" role="status">
        Quét lỗi: {scanView.error}
        {#if scanView.blockedUntil}
          <span> · thử lại sau {new Date(scanView.blockedUntil).toLocaleTimeString('vi-VN')}</span>
        {/if}
      </div>
    {/if}
    {#if streamStatus === 'offline'}
      <div class="notice" role="status">
        <span>Mất kết nối realtime — dữ liệu có thể cũ. Đang thử lại…</span>
      </div>
    {/if}

    {#if page === 'overview'}
      <Overview {navigate} {version} />
    {:else if page === 'scan'}
      <Scan {navigate} {version} />
    {:else if page === 'symbol'}
      <SymbolPage {navigate} {version} {symbol} {horizon} {side} />
    {:else if page === 'ticket'}
      <Ticket {navigate} {version} {symbol} {horizon} {side} {plan} />
    {:else if page === 'positions'}
      <Positions {navigate} {version} />
    {:else if page === 'reports'}
      <Reports />
    {:else if page === 'logs'}
      <Logs />
    {:else if page === 'ops'}
      <Ops {navigate} {version} />
    {:else if page === 'settings'}
      <Settings {version} onSaved={bumpVersion} />
    {:else if page === 'copilot'}
      <Copilot {navigate} />
    {/if}
  </main>
</div>
{/if}
