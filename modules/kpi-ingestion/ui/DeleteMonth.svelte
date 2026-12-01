<script lang="ts">
  // "Delete this month" (ADR-0041 "Amended: deleting a month"): every value of the open service and month, for the wrong-month entry. Shown only
  // when the server says the person may (`canDeleteMonth` of the grid: Admin and the provider's managers) and there is something to delete; the
  // page repeats no rule. A dialog names the service, the month and the number of values before anything is sent. After the delete the page reads
  // its data again (the grid, the coverage, the history), then `ondeleted` lets the page drop what was typed for the month.
  import { unwrap } from '@scorpion/contracts/client';
  import { Alert, ConfirmDialog, failureMessage, failureOf, getShell } from '@scorpion/ui-kit';
  import type { SelectedData } from './loaders.ts';
  import { monthLabel } from './months.ts';

  let { selected, ondeleted }: { selected: SelectedData; ondeleted: () => void } = $props();
  const { t, api, locale, refresh, toaster } = getShell();

  let open = $state(false);
  let busy = $state(false);
  let failed = $state<string>();
  const month = $derived(monthLabel(selected.period, locale()));

  async function remove() {
    busy = true;
    failed = undefined;
    // What the dialog named, kept for the message after the page has read its data again.
    const label = month;
    try {
      const result = await unwrap(
        api.DELETE('/kpi/ingestion/services/{serviceId}/months/{period}', {
          params: { path: { serviceId: selected.service.id, period: selected.period } },
        }),
      );
      open = false;
      await refresh();
      ondeleted();
      toaster.success(t('submit.delete.done', { month: label, count: result.deleted }));
    } catch (error) {
      open = false;
      failed = failureMessage(failureOf(error), t, { 403: t('submit.delete.forbidden') });
    } finally {
      busy = false;
    }
  }
</script>

{#if selected.period && selected.deletion.allowed && selected.deletion.storedCount > 0}
  <div class="flex flex-wrap items-center gap-2">
    <button
      type="button"
      class="btn btn-outline btn-error btn-sm"
      aria-describedby="submit-delete-help"
      onclick={() => {
        failed = undefined;
        open = true;
      }}
    >
      {t('submit.delete.button')}
    </button>
    <span id="submit-delete-help" class="text-xs opacity-70">{t('submit.delete.help')}</span>
  </div>
  <ConfirmDialog
    {open}
    title={t('submit.delete.title', { month })}
    message={t('submit.delete.message', {
      service: selected.service.name,
      month,
      count: selected.deletion.storedCount,
    })}
    confirmLabel={t('submit.delete.confirm')}
    {busy}
    onconfirm={() => void remove()}
    oncancel={() => (open = false)}
  />
{/if}
{#if failed}<Alert kind="error">{failed}</Alert>{/if}
