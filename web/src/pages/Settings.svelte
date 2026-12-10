<script lang="ts">
  import { api, getControlToken, setControlToken } from '../lib/api';
  import type { HealthResponse, MonitorResponse } from '../lib/types';
  import Icon from '../components/Icon.svelte';

  interface Props {
    version: number;
    onSaved: () => void;
  }
  const { version, onSaved }: Props = $props();

  let token = $state(getControlToken());
  let health = $state<HealthResponse | null>(null);
  let monitor = $state<MonitorResponse | null>(null);
  let saved = $state('');
  let testResult = $state('');

  $effect(() => {
    version;
    void load();
  });

  async function load(): Promise<void> {
    const [healthResult, monitorResult] = await Promise.allSettled([
      api<HealthResponse>('/api/health'),
      api<MonitorResponse>('/api/ops/monitor')
    ]);
    if (healthResult.status === 'fulfilled') health = healthResult.value;
    if (monitorResult.status === 'fulfilled') monitor = monitorResult.value;
  }

  function save(): void {
    setControlToken(token.trim());
    saved = token.trim() ? 'Đã lưu token vào localStorage của trình duyệt.' : 'Đã xoá token.';
    onSaved();
  }

  async function test(): Promise<void> {
    setControlToken(token.trim());
    testResult = 'Đang kiểm tra…';
    try {
      const result = await api<HealthResponse>('/api/health');
      testResult = result.ok ? `Kết nối OK · DB ${result.db} · ${result.dataEnv} → ${result.execEnv}` : `API lỗi · DB ${result.db}`;
      health = result;
    } catch {
      testResult = 'Không kết nối được. Kiểm tra server và token.';
    }
  }

  function clearToken(): void {
    token = '';
    setControlToken('');
    saved = 'Đã xoá token. Các trang cần token sẽ trả 401.';
    onSaved();
  }
</script>

<div class="page-head">
  <div class="page-head__text">
    <h1>Cài đặt</h1>
    <p class="subline">Token, môi trường và giới hạn risk. Không lưu API key trên trình duyệt.</p>
  </div>
</div>

<section class="panel">
  <div class="settings-row">
    <div>
      <h3>Control token</h3>
      <p>Token dùng cho header <code>x-control-token</code> của mọi API trừ <code>/api/health</code>. Chỉ lưu trong localStorage máy này.</p>
    </div>
    <div class="settings-card">
      <div class="field">
        <label for="control-token">CONTROL_TOKEN</label>
        <input id="control-token" class="input" type="password" bind:value={token} placeholder="dán token từ .env" autocomplete="off" />
        <span class="help">Không gửi token lên máy chủ khác. Xoá token khi dùng máy chung.</span>
      </div>
      <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap">
        <button class="btn btn--primary" onclick={save}>Lưu token</button>
        <button class="btn" onclick={() => void test()}><Icon name="shield" size={15} /> Kiểm tra</button>
        <button class="btn btn--danger" onclick={clearToken}>Xoá token</button>
      </div>
      {#if saved}<p class="notice" style="margin-top:14px">{saved}</p>{/if}
      {#if testResult}<p class="help" style="margin-top:10px">{testResult}</p>{/if}
    </div>
  </div>

  <div class="settings-row">
    <div>
      <h3>Môi trường</h3>
      <p>Dữ liệu và thực thi tách riêng. Đổi env phải sửa <code>.env</code> và khởi động lại server.</p>
    </div>
    <div class="settings-card">
      <dl class="kv">
        <div><dt>API env</dt><dd>{health?.env ?? '—'}</dd></div>
        <div><dt>DATA_ENV</dt><dd>{health?.dataEnv ?? '—'}</dd></div>
        <div><dt>EXEC_ENV</dt><dd>{health?.execEnv ?? '—'}</dd></div>
        <div><dt>DB</dt><dd>{health?.db ?? '—'}</dd></div>
        <div><dt>Monitor</dt><dd>{monitor?.monitor?.running ? 'đang chạy' : 'tắt'}</dd></div>
        <div><dt>Kill switch</dt><dd>{monitor?.killSwitch.enabled ? 'BẬT' : 'tắt'}</dd></div>
      </dl>
    </div>
  </div>

  <div class="settings-row">
    <div>
      <h3>Giới hạn risk</h3>
      <p>Cố định trong code, không sửa từ UI. Risk động 0.15–1% mỗi lệnh, tổng 3%, tối đa 4 vị thế.</p>
    </div>
    <div class="settings-card">
      <dl class="kv">
        <div><dt>Risk / lệnh</dt><dd>0.15% – 1.00%</dd></div>
        <div><dt>Tổng risk</dt><dd>≤ 3%</dd></div>
        <div><dt>Số vị thế</dt><dd>≤ 4</dd></div>
        <div><dt>Leverage</dt><dd>5x isolated</dd></div>
        <div><dt>Drift tối đa</dt><dd>0.30%</dd></div>
        <div><dt>Plan TTL</dt><dd>5 phút</dd></div>
      </dl>
    </div>
  </div>

  <div class="settings-row">
    <div>
      <h3>Chế độ thực thi</h3>
      <p>Mặc định paper. Live chỉ khi <code>EXEC_MODE=live</code> và có API key trên server.</p>
    </div>
    <div class="settings-card">
      <dl class="kv">
        <div><dt>EXEC_MODE</dt><dd>paper (mặc định)</dd></div>
        <div><dt>Lệnh thật</dt><dd>cần xác nhận 2 bước</dd></div>
        <div><dt>Rate limit</dt><dd>30 request / phút</dd></div>
        <div><dt>Journal</dt><dd>append-only</dd></div>
      </dl>
    </div>
  </div>
</section>
