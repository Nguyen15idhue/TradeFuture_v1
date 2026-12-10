<script lang="ts">
  interface Props {
    pass: number;
    total?: number;
    fails?: string[];
    showCount?: boolean;
  }
  const { pass, total = 7, fails = [], showCount = true }: Props = $props();
  const bars = $derived(Array.from({ length: total }, (_, index) => index < pass));
</script>

<span class="meter" title={fails.length ? `Fail: ${fails.join(', ')}` : 'Tất cả gate pass'}>
  <span class="meter__bars" aria-hidden="true">
    {#each bars as on}
      <span class="meter__bar" class:on></span>
    {/each}
  </span>
  {#if showCount}
    <span class="mono">{pass}/{total}</span>
  {/if}
</span>
