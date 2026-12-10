<script lang="ts">
  // Administration, OSIRIS imports: the stored runs of the import and of the dry run, newest first, with their counts and the
  // held removals that wait for a decision. A run opens its report. Runs older than the setting `runRetentionDays` are gone.
  import { Breadcrumb, getShell, Pagination, Time } from '@scorpion/ui-kit';
  import { RUNS_PAGE_SIZE, type RunsData } from './loaders.ts';
  import { OSIRIS_PATHS } from './routes.ts';

  let { data }: { data: RunsData } = $props();
  const { t, href, goto } = getShell();

  const runPath = (id: string) => href(OSIRIS_PATHS.run.replace(':id', id));
</script>

<svelte:head><title>{t('admin.osiris.runs.title')}</title></svelte:head>

<div class="flex flex-col gap-8">
  <Breadcrumb
    items={[{ label: t('nav.section.admin') }, { label: t('admin.osiris.runs.title') }]}
  />
  <h1 class="text-2xl font-bold">{t('admin.osiris.runs.title')}</h1>
  <p class="max-w-prose">{t('admin.osiris.runs.lead')}</p>

  {#if data.runs.length === 0}
    <p>{t('admin.osiris.runs.none')}</p>
  {:else}
    <div class="overflow-x-auto">
      <table class="table">
        <caption class="sr-only">{t('admin.osiris.runs.title')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('admin.osiris.runs.col.started')}</th>
            <th scope="col">{t('admin.osiris.runs.col.mode')}</th>
            <th scope="col">{t('admin.osiris.runs.col.found')}</th>
            <th scope="col">{t('admin.osiris.runs.col.publications')}</th>
            <th scope="col">{t('admin.osiris.runs.col.added')}</th>
            <th scope="col">{t('admin.osiris.runs.col.removed')}</th>
            <th scope="col">{t('admin.osiris.runs.col.held')}</th>
            <th scope="col">{t('admin.osiris.runs.col.problems')}</th>
          </tr>
        </thead>
        <tbody>
          {#each data.runs as run (run.id)}
            <tr>
              <th scope="row" class="font-normal">
                <a class="link" href={runPath(run.id)}><Time iso={run.startedAt} /></a>
                {#if run.error}
                  <span class="badge badge-error ml-2">
                    {t('admin.osiris.runs.failed', { reason: run.error })}
                  </span>
                {/if}
              </th>
              <td>{t(`admin.osiris.mode.${run.mode}`)}</td>
              <td>{run.found} / {run.services}</td>
              <td>{run.publications}</td>
              <td>{run.added}</td>
              <td>{run.removed}</td>
              <td>
                {run.held}
                {#if run.heldOpen > 0}
                  <span class="badge badge-warning ml-2">
                    {t('admin.osiris.runs.waiting', { count: run.heldOpen })}
                  </span>
                {/if}
              </td>
              <td>{run.problems}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <Pagination
      page={data.page}
      pageSize={RUNS_PAGE_SIZE}
      total={data.total}
      onpage={(page: number) =>
        void goto(href(OSIRIS_PATHS.runs) + (page > 0 ? `?page=${page}` : ''))}
    />
  {/if}
</div>
