<script lang="ts">
  // Administration, SRP runs: the stored runs of the sync and of the dry run, newest first, with their counts. A run opens its
  // report (the problems, grouped by kind). Runs older than the setting `runRetentionDays` are gone.
  import { Breadcrumb, getShell, Pagination, Time } from '@scorpion/ui-kit';
  import { RUNS_PAGE_SIZE, type RunsData } from './loaders.ts';
  import { SRP_PATHS } from './routes.ts';

  let { data }: { data: RunsData } = $props();
  const { t, href, goto } = getShell();

  const runPath = (id: string) => href(SRP_PATHS.run.replace(':id', id));
</script>

<svelte:head><title>{t('admin.srp.runs.title')}</title></svelte:head>

<div class="flex flex-col gap-8">
  <Breadcrumb
    items={[
      { label: t('nav.section.admin') },
      { label: t('admin.srp.title'), href: href(SRP_PATHS.matching) },
      { label: t('admin.srp.runs.title') },
    ]}
  />
  <h1 class="text-2xl font-bold">{t('admin.srp.runs.title')}</h1>
  <p class="max-w-prose">{t('admin.srp.runs.lead')}</p>

  {#if data.runs.length === 0}
    <p>{t('admin.srp.runs.none')}</p>
  {:else}
    <div class="overflow-x-auto">
      <table class="table">
        <caption class="sr-only">{t('admin.srp.runs.title')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('admin.srp.runs.col.started')}</th>
            <th scope="col">{t('admin.srp.runs.col.mode')}</th>
            <th scope="col">{t('admin.srp.runs.col.seen')}</th>
            <th scope="col">{t('admin.srp.runs.col.created')}</th>
            <th scope="col">{t('admin.srp.runs.col.updated')}</th>
            <th scope="col">{t('admin.srp.runs.col.terminated')}</th>
            <th scope="col">{t('admin.srp.runs.col.kept')}</th>
            <th scope="col">{t('admin.srp.runs.col.problems')}</th>
          </tr>
        </thead>
        <tbody>
          {#each data.runs as run (run.id)}
            <tr>
              <th scope="row" class="font-normal">
                <a class="link" href={runPath(run.id)}><Time iso={run.startedAt} /></a>
                {#if run.error}
                  <span class="badge badge-error ml-2">
                    {t('admin.srp.runs.failed', { reason: run.error })}
                  </span>
                {/if}
              </th>
              <td>{t(`admin.srp.mode.${run.mode}`)}</td>
              <td>{run.seen}</td>
              <td>{run.created}</td>
              <td>{run.updated}</td>
              <td>{run.terminated}</td>
              <td>{run.kept}</td>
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
      onpage={(page: number) => void goto(href(SRP_PATHS.runs) + (page > 0 ? `?page=${page}` : ''))}
    />
  {/if}
</div>
