<script lang="ts">
  interface Props {
    page: number;
    pageSize: number;
    count: number;
    onPage: (page: number) => void;
  }
  const { page, pageSize, count, onPage }: Props = $props();

  const total = $derived(Math.max(1, Math.ceil(count / pageSize)));
  const from = $derived(count === 0 ? 0 : (page - 1) * pageSize + 1);
  const to = $derived(Math.min(count, page * pageSize));
</script>

{#if count > pageSize}
  <div class="panel__foot" style="display:flex;justify-content:space-between;align-items:center;gap:12px">
    <span class="faint">{from}–{to} / {count}</span>
    <div style="display:flex;gap:6px;align-items:center">
      <button class="btn btn--ghost btn--sm" disabled={page <= 1} onclick={() => onPage(page - 1)}>Trước</button>
      <span class="chip">{page}/{total}</span>
      <button class="btn btn--ghost btn--sm" disabled={page >= total} onclick={() => onPage(page + 1)}>Sau</button>
    </div>
  </div>
{/if}
