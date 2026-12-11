<script lang="ts">
  import { onMount } from 'svelte';

  interface Props {
    onSuccess: () => void;
  }
  const { onSuccess }: Props = $props();

  type Mode = 'loading' | 'setup' | 'login' | 'error';
  let mode = $state<Mode>('loading');
  let username = $state('');
  let password = $state('');
  let confirm = $state('');
  let error = $state('');
  let busy = $state(false);

  async function me(): Promise<void> {
    try {
      const response = await fetch('/api/auth/me');
      const body = await response.json() as { setup?: boolean; authenticated?: boolean };
      if (body.authenticated) {
        onSuccess();
        return;
      }
      mode = body.setup ? 'login' : 'setup';
    } catch {
      mode = 'error';
      error = 'Không kết nối được API đăng nhập.';
    }
  }

  onMount(() => { void me(); });

  async function submit(): Promise<void> {
    if (busy) return;
    error = '';
    if (mode === 'setup' && password !== confirm) {
      error = 'Mật khẩu nhập lại không khớp.';
      return;
    }
    busy = true;
    try {
      const path = mode === 'setup' ? '/api/auth/setup' : '/api/auth/login';
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const body = await response.json() as { ok?: boolean; reply?: string; code?: string };
      if (!response.ok || !body.ok) {
        error = body.reply ?? body.code ?? `Lỗi ${response.status}`;
        return;
      }
      onSuccess();
    } catch (err) {
      error = `Không kết nối được: ${String(err)}`;
    } finally {
      busy = false;
    }
  }
</script>

<div style="min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--ground)">
  <div class="panel" style="width:min(420px,100%);padding:28px">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:18px">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
        <path d="M3 20h18" /><path d="M5 16V9" /><path d="M9 16V5" /><path d="M13 16v-4" /><path d="M17 16V7" />
      </svg>
      <div>
        <strong>Market Copilot</strong>
        <div class="faint" style="font-size:12px">Demo futures workspace</div>
      </div>
    </div>

    {#if mode === 'loading'}
      <div class="empty">Đang kiểm tra đăng nhập…</div>
    {:else if mode === 'error'}
      <div class="error-line">{error}</div>
      <button class="btn" style="margin-top:12px" onclick={() => { mode = 'loading'; void me(); }}>Thử lại</button>
    {:else}
      <h1 style="font-size:22px;margin:0 0 6px">{mode === 'setup' ? 'Tạo tài khoản quản trị' : 'Đăng nhập'}</h1>
      <p class="subline" style="margin:0 0 18px">
        {mode === 'setup'
          ? 'Chỉ tạo một tài khoản duy nhất. Tài khoản được lưu trong database.'
          : 'Nhập tài khoản đã tạo để vào hệ thống.'}
      </p>

      <form onsubmit={(event) => { event.preventDefault(); void submit(); }} style="display:grid;gap:12px">
        <label style="display:grid;gap:6px">
          <span class="faint">Tên đăng nhập</span>
          <input class="input" bind:value={username} autocomplete="username" required minlength="3" maxlength="64" />
        </label>
        <label style="display:grid;gap:6px">
          <span class="faint">Mật khẩu</span>
          <input class="input" type="password" bind:value={password} autocomplete={mode === 'setup' ? 'new-password' : 'current-password'} required minlength="8" maxlength="128" />
        </label>
        {#if mode === 'setup'}
          <label style="display:grid;gap:6px">
            <span class="faint">Nhập lại mật khẩu</span>
            <input class="input" type="password" bind:value={confirm} autocomplete="new-password" required minlength="8" maxlength="128" />
          </label>
        {/if}
        {#if error}<div class="error-line">{error}</div>{/if}
        <button class="btn btn--primary" type="submit" disabled={busy}>
          {busy ? 'Đang xử lý…' : mode === 'setup' ? 'Tạo tài khoản' : 'Đăng nhập'}
        </button>
      </form>

      {#if mode === 'login'}
        <p class="faint" style="font-size:12px;margin:14px 0 0">
          Quên mật khẩu? Tài khoản nằm trong bảng <code>auth_users</code>; cần reset trực tiếp trên VPS.
        </p>
      {/if}
    {/if}
  </div>
</div>
