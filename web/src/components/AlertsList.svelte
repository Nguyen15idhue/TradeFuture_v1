<script lang="ts">
  import type { AlertRow } from '../lib/types';
  import { ago } from '../lib/format';

  interface Props {
    alerts: AlertRow[];
    onAck?: (id: number) => void;
    empty?: string;
  }
  const { alerts, onAck, empty = 'Không có alert nào.' }: Props = $props();
</script>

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
        <div class="alert-item__body">
          <div class="alert-item__title">
            <strong>{alert.kind}</strong>
            {#if alert.symbol}<span class="chip">{alert.symbol}</span>{/if}
            {#if alert.ackAt}<span class="chip chip--ok">đã ack</span>{/if}
          </div>
          <div class="alert-item__meta">{ago(alert.ts)} · {alert.severity}</div>
          <div class="alert-item__msg">{alert.message}</div>
        </div>
        {#if onAck && !alert.ackAt}
          <button class="btn btn--ghost btn--sm" onclick={() => onAck(alert.id)}>Ack</button>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
