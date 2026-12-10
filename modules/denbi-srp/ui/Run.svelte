<script lang="ts">
  // Administration, one SRP run: its counts and its report (spec §6), the problem lines grouped by kind in the order of the
  // report, each with the SRP id, the service name, the problem and what the sync did. A kind can be shown alone.
  import { Breadcrumb, getShell, Pagination, Time } from '@scorpion/ui-kit';
  import { PROBLEMS_PAGE_SIZE, type ProblemRow, type RunData } from './loaders.ts';
  import { SRP_PATHS } from './routes.ts';

  let { data }: { data: RunData } = $props();
  const { t, href, goto } = getShell();

  const self = $derived(href(SRP_PATHS.run.replace(':id', data.run.id)));
  const address = (kind: string | undefined, page: number) => {
    const parts = [
      ...(kind ? [`kind=${encodeURIComponent(kind)}`] : []),
      ...(page > 0 ? [`page=${page}`] : []),
    ];
    return self + (parts.length > 0 ? `?${parts.join('&')}` : '');
  };

  /** The lines of this page, grouped by kind (they come sorted by kind). */
  const groups = $derived.by(() => {
    const out: { kind: string; rows: ProblemRow[] }[] = [];
    for (const row of data.problems) {
      const last = out.at(-1);
      if (last?.kind === row.kind) last.rows.push(row);
      else out.push({ kind: row.kind, rows: [row] });
    }
    return out;
  });
  const linesOf = (kind: string) => data.kinds.find((row) => row.kind === kind)?.lines ?? 0;
  const known = (kind: string) => t(`admin.srp.kind.${kind}`) !== `admin.srp.kind.${kind}`;
</script>

<svelte:head><title>{t('admin.srp.run.title')}</title></svelte:head>

<div class="flex flex-col gap-8">
  <Breadcrumb
    items={[
      { label: t('nav.section.admin') },
      { label: t('admin.srp.title'), href: href(SRP_PATHS.matching) },
      { label: t('admin.srp.runs.title'), href: href(SRP_PATHS.runs) },
      { label: t('admin.srp.run.title') },
    ]}
  />
  <h1 class="text-2xl font-bold">{t('admin.srp.run.title')}</h1>

  <dl class="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
    <dt class="font-medium">{t('admin.srp.runs.col.started')}</dt>
    <dd><Time iso={data.run.startedAt} /></dd>
    <dt class="font-medium">{t('admin.srp.runs.col.mode')}</dt>
    <dd>{t(`admin.srp.mode.${data.run.mode}`)}</dd>
    {#if data.run.error}
      <dt class="font-medium">{t('admin.srp.run.error')}</dt>
      <dd>
        {t(`admin.srp.reason.${data.run.error}`) === `admin.srp.reason.${data.run.error}`
          ? data.run.error
          : t(`admin.srp.reason.${data.run.error}`)}
      </dd>
    {/if}
    <dt class="font-medium">{t('admin.srp.runs.col.seen')}</dt>
    <dd>{data.run.seen}</dd>
    <dt class="font-medium">{t('admin.srp.runs.col.created')}</dt>
    <dd>{data.run.created}</dd>
    <dt class="font-medium">{t('admin.srp.runs.col.updated')}</dt>
    <dd>{data.run.updated}</dd>
    <dt class="font-medium">{t('admin.srp.runs.col.terminated')}</dt>
    <dd>{data.run.terminated}</dd>
    <dt class="font-medium">{t('admin.srp.runs.col.kept')}</dt>
    <dd>{data.run.kept}</dd>
    <dt class="font-medium">{t('admin.srp.runs.col.problems')}</dt>
    <dd>{data.run.problems}</dd>
  </dl>
  {#if data.run.mode === 'dry'}<p class="max-w-prose">{t('admin.srp.run.dry')}</p>{/if}

  <section class="flex flex-col gap-4" aria-labelledby="problems-title">
    <h2 id="problems-title" class="text-xl font-semibold">{t('admin.srp.run.problems')}</h2>
    {#if data.kinds.length === 0}
      <p>{t('admin.srp.run.none')}</p>
    {:else}
      <nav aria-label={t('admin.srp.run.kinds')}>
        <ul class="flex flex-wrap gap-2">
          <li>
            <a class="btn btn-xs" class:btn-active={!data.kind} href={address(undefined, 0)}>
              {t('admin.srp.run.allKinds', { count: data.run.problems })}
            </a>
          </li>
          {#each data.kinds as row (row.kind)}
            <li>
              <a
                class="btn btn-xs"
                class:btn-active={data.kind === row.kind}
                href={address(row.kind, 0)}
              >
                {known(row.kind) ? t(`admin.srp.kind.${row.kind}`) : row.kind} ({row.lines})
              </a>
            </li>
          {/each}
        </ul>
      </nav>
      {#each groups as group (group.kind)}
        <section class="flex flex-col gap-2">
          <h3 class="text-lg font-semibold">
            {known(group.kind) ? t(`admin.srp.kind.${group.kind}`) : group.kind}
            <span class="text-sm font-normal opacity-70">
              {t('admin.srp.run.lines', { count: linesOf(group.kind) })}
            </span>
          </h3>
          <div class="overflow-x-auto">
            <table class="table table-sm">
              <thead>
                <tr>
                  <th scope="col">{t('admin.srp.col.record')}</th>
                  <th scope="col">{t('admin.srp.run.detail')}</th>
                  <th scope="col">{t('admin.srp.run.action')}</th>
                </tr>
              </thead>
              <tbody>
                {#each group.rows as row (row.id)}
                  <tr>
                    <th scope="row" class="font-normal">
                      {row.serviceName ?? t('admin.srp.run.settings')}
                      {#if row.srpId}<span class="block font-mono text-xs opacity-70">
                          {row.srpId}
                        </span>{/if}
                    </th>
                    <td>{row.detail}</td>
                    <td>{row.action}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
      {/each}
      <Pagination
        page={data.page}
        pageSize={PROBLEMS_PAGE_SIZE}
        total={data.total}
        onpage={(page: number) => void goto(address(data.kind, page))}
      />
    {/if}
  </section>
</div>
