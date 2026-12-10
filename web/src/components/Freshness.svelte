<script lang="ts">
  import { onMount } from 'svelte';
  import { ago } from '../lib/format';
  import { getStreamStatus, subscribeStatus, type StreamStatus } from '../lib/stream';

  interface Props {
    asOf: number | null | undefined;
    freshnessMs?: number;
    label?: string;
  }
  const { asOf, freshnessMs = 60_000, label = 'dữ liệu' }: Props = $props();

  let now = $state(Date.now());
  let streamStatus = $state<StreamStatus>(getStreamStatus());

  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    const off = subscribeStatus((next) => (streamStatus = next));
    return () => {
      clearInterval(timer);
      off();
    };
  });

  const age = $derived(asOf ? Math.max(0, now - asOf) : null);
  const stale = $derived(age !== null && age > freshnessMs);
  const offline = $derived(streamStatus === 'offline' || streamStatus === 'unauthorized');
</script>

<span class="freshness">
  {#if offline}
    <span class="chip chip--bad">OFFLINE</span>
  {:else if stale}
    <span class="chip chip--warn">STALE</span>
  {/if}
  <span class="faint">{label} {asOf ? ago(asOf, now) : '—'}</span>
</span>
