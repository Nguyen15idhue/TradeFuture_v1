<script lang="ts">
  import type { AlertRow } from '../lib/types';
  import { ago } from '../lib/format';

  interface Props {
    alerts: AlertRow[];
    onAck?: (id: number) => void;
    onAckAll?: () => void;
    onOpen?: (alert: AlertRow) => void;
    empty?: string;
  }
  const { alerts, onAck, onAckAll, onOpen, empty = 'Không có alert nào.' }: Props = $props();

  const labels: Record<string, string> = {
    SWEEP_RECLAIM: 'Quét & reclaim',
    SWEEP_SUSPECTED: 'Nghi quét',
    REVERSAL: 'Đảo chiều xác nhận',
    REVERSAL_CONFIRMED: 'Đảo chiều xác nhận',
    MIXED: 'Tín hiệu lẫn',
    NOISE: 'Nhiễu',
    DATA_UNKNOWN: 'Thiếu dữ liệu',
    NEWS_SHOCK: 'Tin shock',
    BOUNCE_RECLAIM: 'Bounce reclaim',
    HOLD: 'Giữ lệnh',
    PARTIAL: 'Chốt một phần',
    TIME_STOP: 'Hết giờ',
    CHECKPOINT_3H: 'Checkpoint',
    SL_MOVED: 'Dời SL',
    SLTP_MISSING: 'Thiếu SL/TP',
    ORPHAN_ALGO: 'Algo mồ côi',
    ORPHAN_POSITION: 'Vị thế ngoài hệ thống',
    CLOSE_FAILED: 'Đóng thất bại',
    LIQUIDATION_NEAR: 'Gần thanh lý'
  };
  const label = (kind: string): string => labels[kind] ?? kind;
</script>

{#if onAckAll && alerts.some((alert) => !alert.ackAt)}
  <div style="display:flex;justify-content:flex-end;margin-bottom:6px">
    <button class="btn btn--ghost btn--sm" onclick={onAckAll}>Ack tất cả</button>
  </div>
{/if}
{#if alerts.length === 0}
  <div class="empty">{empty}</div>
{:else}
  <ul class="alert-list">
    {#each alerts as alert (alert.id)}
      <li class="alert-item">
        <span
          class="dot"
          class:dot--bad={alert.severity === 'critical'}
          class:dot--warn={alert.severity === 'warn'}
          class:dot--ok={alert.severity === 'info'}
          style="margin-top:6px"
        ></span>
        <button
          class="alert-item__body"
          type="button"
          onclick={() => onOpen?.(alert)}
          disabled={!onOpen}
          style="border:0;background:none;text-align:left;padding:0;color:inherit;font:inherit;width:100%;cursor:{onOpen ? 'pointer' : 'default'}"
        >
          <div class="alert-item__title">
            <strong>{label(alert.kind)}</strong>
            <span class="faint">{alert.kind}</span>
            {#if alert.symbol}<span class="chip">{alert.symbol}</span>{/if}
            {#if alert.ackAt}<span class="chip chip--ok">đã ack</span>{/if}
          </div>
          <div class="alert-item__meta">{ago(alert.ts)} · {alert.severity}</div>
          <div class="alert-item__msg">{alert.message}</div>
        </button>
        {#if onAck && !alert.ackAt}
          <button class="btn btn--ghost btn--sm" onclick={(event) => { event.stopPropagation(); onAck(alert.id); }}>Ack</button>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
