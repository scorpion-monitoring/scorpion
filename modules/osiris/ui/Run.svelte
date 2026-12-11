<script lang="ts">
  // Administration, one OSIRIS run: its counts, the removals it held per service with "Remove" (after a confirmation) and "Keep",
  // and its problem lines grouped by kind in the order of the report. A kind can be shown alone. Both decisions go through the
  // generated client to the routes behind osiris.admin, which the server checks again; the outcome, including what was gone or
  // left alone, is shown, and the page is read again.
  import { unwrap } from '@scorpion/contracts/client';
  import {
    Alert,
    Breadcrumb,
    ConfirmDialog,
    failureMessage,
    failureOf,
    getShell,
    Pagination,
    Time,
  } from '@scorpion/ui-kit';
  import {
    HELD_PAGE_SIZE,
    PROBLEMS_PAGE_SIZE,
    runAddress,
    type HeldSet,
    type ProblemRow,
    type RunData,
  } from './loaders.ts';
  import { OSIRIS_PATHS } from './routes.ts';

  let { data }: { data: RunData } = $props();
  const { t, href, goto, api, refresh, toaster, locale } = getShell();

  const self = $derived(href(OSIRIS_PATHS.run.replace(':id', data.run.id)));
  const address = (query: { kind?: string | undefined; page?: number; hpage?: number }) =>
    runAddress(self, query);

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
  const known = (key: string) => t(key) !== key;
  const kindText = (kind: string) =>
    known(`admin.osiris.kind.${kind}`) ? t(`admin.osiris.kind.${kind}`) : kind;
  const servicePath = (slug: string) => href(`/services/${encodeURIComponent(slug)}`);
  const doiHref = (doi: string) =>
    `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`;
  const dateText = (iso: string) => new Date(iso).toLocaleDateString(locale());
  const nameOf = (set: HeldSet) => set.service?.name ?? t('admin.osiris.held.serviceGone');

  const counts = $derived(
    (
      [
        'services',
        'found',
        'skipped',
        'activities',
        'publications',
        'withoutDoi',
        ...(data.run.mode === 'import' ? (['added', 'removed', 'held'] as const) : []),
        'idFallbacks',
        'problems',
      ] as const
    ).map((key) => ({ key, value: data.run[key] })),
  );

  // ----- the decisions -------------------------------------------------------------------------------
  let releasing = $state<HeldSet>();
  let busy = $state(false);
  let failed = $state<string>();

  async function decide(set: HeldSet, decision: 'release' | 'dismiss') {
    busy = true;
    failed = undefined;
    const path = { runId: data.run.id, serviceId: set.serviceId };
    try {
      const outcome = await unwrap(
        decision === 'release'
          ? api.POST('/osiris/runs/{runId}/held/{serviceId}/release', { params: { path } })
          : api.POST('/osiris/runs/{runId}/held/{serviceId}/dismiss', { params: { path } }),
      );
      toaster.success(
        t(
          decision === 'release'
            ? 'admin.osiris.held.outcome.released'
            : 'admin.osiris.held.outcome.dismissed',
          { service: nameOf(set), ...outcome },
        ),
      );
      await refresh();
    } catch (error) {
      const failure = failureOf(error);
      failed = failureMessage(failure, t, {
        403: t('admin.osiris.held.forbidden'),
        404: t('admin.osiris.held.gone'),
        409: t('admin.osiris.held.decidedAlready'),
      });
      if (failure.status === 404 || failure.status === 409) await refresh();
    } finally {
      busy = false;
      releasing = undefined;
    }
  }
</script>

<svelte:head><title>{t('admin.osiris.run.title')}</title></svelte:head>

<div class="flex flex-col gap-8">
  <Breadcrumb
    items={[
      { label: t('nav.section.admin') },
      { label: t('admin.osiris.runs.title'), href: href(OSIRIS_PATHS.runs) },
      { label: t('admin.osiris.run.title') },
    ]}
  />
  <h1 class="text-2xl font-bold">{t('admin.osiris.run.title')}</h1>

  <section class="flex flex-col gap-2" aria-labelledby="counts-title">
    <h2 id="counts-title" class="sr-only">{t('admin.osiris.run.counts')}</h2>
    <dl class="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
      <dt class="font-medium">{t('admin.osiris.runs.col.started')}</dt>
      <dd><Time iso={data.run.startedAt} /></dd>
      <dt class="font-medium">{t('admin.osiris.runs.col.mode')}</dt>
      <dd>{t(`admin.osiris.mode.${data.run.mode}`)}</dd>
      {#if data.run.error}
        <dt class="font-medium">{t('admin.osiris.run.error')}</dt>
        <dd>
          {known(`admin.osiris.reason.${data.run.error}`)
            ? t(`admin.osiris.reason.${data.run.error}`)
            : data.run.error}
        </dd>
      {/if}
      {#each counts as row (row.key)}
        <dt class="font-medium">{t(`admin.osiris.count.${row.key}`)}</dt>
        <dd>{row.value}</dd>
      {/each}
    </dl>
    {#if data.run.mode === 'dry'}<p class="max-w-prose">{t('admin.osiris.run.dry')}</p>{/if}
  </section>

  {#if data.run.mode === 'import'}
    <section class="flex flex-col gap-4" aria-labelledby="held-title">
      <h2 id="held-title" class="text-xl font-semibold">{t('admin.osiris.held.title')}</h2>
      {#if failed}<Alert kind="error">{failed}</Alert>{/if}
      {#if data.heldTotal === 0}
        <p>{t('admin.osiris.held.none')}</p>
        {#if data.run.held > 0}<p class="max-w-prose text-sm">
            {t('admin.osiris.held.replaced')}
          </p>{/if}
      {:else}
        <p class="max-w-prose">{t('admin.osiris.held.lead')}</p>
        <p class="max-w-prose text-sm">{t('admin.osiris.held.replaced')}</p>
        {#each data.held as set (set.serviceId)}
          <section
            class="border-base-300 flex flex-col gap-2 rounded-box border p-3"
            aria-labelledby="held-{set.serviceId}"
            data-testid="held-set"
          >
            <h3 id="held-{set.serviceId}" class="text-lg font-semibold">
              {#if set.service}
                <a class="link" href={servicePath(set.service.slug)}>{set.service.name}</a>
              {:else}
                {t('admin.osiris.held.serviceGone')}
              {/if}
              <span class="text-sm font-normal opacity-70">
                {t('admin.osiris.held.count', { count: set.publications.length })}
              </span>
            </h3>
            <div class="overflow-x-auto">
              <table class="table table-sm">
                <caption class="sr-only">
                  {t('admin.osiris.held.caption', { service: nameOf(set) })}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t('admin.osiris.held.col.publication')}</th>
                    <th scope="col">{t('admin.osiris.held.col.activity')}</th>
                  </tr>
                </thead>
                <tbody>
                  {#each set.publications as publication (publication.publicationId)}
                    <tr>
                      <th scope="row" class="font-normal">
                        {#if publication.doi}
                          <a class="link" href={doiHref(publication.doi)} rel="noopener noreferrer">
                            {publication.title ?? publication.doi}
                          </a>
                          {#if publication.title}
                            <span class="block font-mono text-xs opacity-70">
                              {publication.doi}
                            </span>
                          {/if}
                        {:else}
                          <span class="opacity-70">{t('admin.osiris.held.publicationGone')}</span>
                        {/if}
                      </th>
                      <td class="font-mono text-xs">{publication.activityId}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            {#if set.decision === null}
              <div class="flex flex-wrap gap-2">
                <button
                  type="button"
                  class="btn btn-error btn-sm"
                  disabled={busy}
                  aria-label={t('admin.osiris.held.releaseLabel', { service: nameOf(set) })}
                  onclick={() => (releasing = set)}
                >
                  {t('admin.osiris.held.release')}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={busy}
                  aria-label={t('admin.osiris.held.dismissLabel', { service: nameOf(set) })}
                  onclick={() => void decide(set, 'dismiss')}
                >
                  {t('admin.osiris.held.dismiss')}
                </button>
              </div>
            {:else if set.decidedAt}
              <p class="text-sm">
                {t(`admin.osiris.held.decided.${set.decision}`, { date: dateText(set.decidedAt) })}
              </p>
            {/if}
          </section>
        {/each}
        <Pagination
          page={data.heldPage}
          pageSize={HELD_PAGE_SIZE}
          total={data.heldTotal}
          onpage={(hpage: number) =>
            void goto(address({ kind: data.kind, page: data.page, hpage }))}
        />
      {/if}
    </section>
  {/if}

  <section class="flex flex-col gap-4" aria-labelledby="problems-title">
    <h2 id="problems-title" class="text-xl font-semibold">{t('admin.osiris.run.problems')}</h2>
    {#if data.kinds.length === 0}
      <p>{t('admin.osiris.run.none')}</p>
    {:else}
      <nav aria-label={t('admin.osiris.run.kinds')}>
        <ul class="flex flex-wrap gap-2">
          <li>
            <a
              class="btn btn-xs"
              class:btn-active={!data.kind}
              href={address({ hpage: data.heldPage })}
            >
              {t('admin.osiris.run.allKinds', { count: data.run.problems })}
            </a>
          </li>
          {#each data.kinds as row (row.kind)}
            <li>
              <a
                class="btn btn-xs"
                class:btn-active={data.kind === row.kind}
                href={address({ kind: row.kind, hpage: data.heldPage })}
              >
                {kindText(row.kind)} ({row.lines})
              </a>
            </li>
          {/each}
        </ul>
      </nav>
      {#each groups as group (group.kind)}
        <section class="flex flex-col gap-2">
          <h3 class="text-lg font-semibold">
            {kindText(group.kind)}
            <span class="text-sm font-normal opacity-70">
              {t('admin.osiris.run.lines', { count: linesOf(group.kind) })}
            </span>
          </h3>
          <div class="overflow-x-auto">
            <table class="table table-sm">
              <thead>
                <tr>
                  <th scope="col">{t('admin.osiris.run.col.service')}</th>
                  <th scope="col">{t('admin.osiris.run.col.activity')}</th>
                  <th scope="col">{t('admin.osiris.run.col.detail')}</th>
                </tr>
              </thead>
              <tbody>
                {#each group.rows as row (row.id)}
                  <tr>
                    <th scope="row" class="font-normal">
                      {#if row.service}
                        <a class="link" href={servicePath(row.service.slug)}>{row.service.name}</a>
                      {:else if row.serviceId}
                        {t('admin.osiris.run.unknownService')}
                      {:else}
                        {t('admin.osiris.run.infrastructures')}
                      {/if}
                      {#if row.infrastructureId}<span class="block font-mono text-xs opacity-70">
                          {row.infrastructureId}
                        </span>{/if}
                    </th>
                    <td class="font-mono text-xs">{row.activityId ?? ''}</td>
                    <td>{row.detail}</td>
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
        onpage={(page: number) =>
          void goto(address({ kind: data.kind, page, hpage: data.heldPage }))}
      />
    {/if}
  </section>
</div>

<ConfirmDialog
  open={releasing !== undefined}
  title={t('admin.osiris.held.confirmTitle', { service: releasing ? nameOf(releasing) : '' })}
  message={t('admin.osiris.held.confirmMessage')}
  confirmLabel={t('admin.osiris.held.confirm')}
  {busy}
  onconfirm={() => {
    if (releasing) void decide(releasing, 'release');
  }}
  oncancel={() => (releasing = undefined)}
/>
