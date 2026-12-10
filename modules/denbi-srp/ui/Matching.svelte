<script lang="ts">
  // Administration, SRP matching (spec §4): every SRP record the runs have seen, with the three best name suggestions while it
  // is open, and the three decisions (same as a service, new service, ignore). Below, the reverse list: the services of this
  // instance that no record links to. The list comes from the stored records, never from a live call to the SRP.
  import {
    Alert,
    Breadcrumb,
    Dialog,
    failureMessage,
    failureOf,
    getShell,
    Pagination,
    Time,
  } from '@scorpion/ui-kit';
  import { unwrap } from '@scorpion/contracts/client';
  import {
    matchingSearch,
    RECORD_STATES,
    RECORDS_PAGE_SIZE,
    SERVICES_PAGE_SIZE,
    type Decision,
    type MatchingData,
    type MatchingQuery,
    type RecordRow,
    type UnlinkedService,
  } from './loaders.ts';
  import { SRP_PATHS } from './routes.ts';

  let { data }: { data: MatchingData } = $props();
  const { t, href, goto, api, refresh, toaster } = getShell();

  let busy = $state(false);
  let failed = $state<string>();
  // The record whose service is picked in the dialog, the search in it and its answer.
  let picking = $state<RecordRow>();
  let search = $state('');
  let found = $state<UnlinkedService[]>([]);
  let searched = $state(false);
  // The search box of the reverse list (applied with its button); it follows the address.
  let reverseQuery = $derived(data.query.q ?? '');

  const go = (change: Partial<MatchingQuery>) =>
    goto(href(SRP_PATHS.matching) + matchingSearch({ ...data.query, ...change }), { keep: true });

  async function decide(
    row: RecordRow,
    decision: Decision,
    service?: { id: string; name: string },
  ) {
    busy = true;
    failed = undefined;
    try {
      await unwrap(
        api.PUT('/denbi-srp/records/{srpId}/decision', {
          params: { path: { srpId: row.srpId } },
          body: { decision, ...(service ? { serviceId: service.id } : {}) },
        }),
      );
      toaster.success(
        service
          ? t('admin.srp.decided.linked', { record: row.serviceName, service: service.name })
          : t(`admin.srp.decided.${decision}`, { record: row.serviceName }),
      );
      picking = undefined;
      await refresh();
    } catch (error) {
      const failure = failureOf(error);
      failed = failureMessage(failure, t, {
        403: t('admin.srp.forbidden'),
        404: t('admin.srp.gone'),
        409: t('admin.srp.taken'),
      });
      if (failure.status === 404 || failure.status === 409) await refresh();
    } finally {
      busy = false;
    }
  }

  async function undo(row: RecordRow) {
    busy = true;
    failed = undefined;
    try {
      await unwrap(
        api.DELETE('/denbi-srp/records/{srpId}/decision', {
          params: { path: { srpId: row.srpId } },
        }),
      );
      toaster.success(t('admin.srp.undone', { record: row.serviceName }));
      await refresh();
    } catch (error) {
      failed = failureMessage(failureOf(error), t, { 403: t('admin.srp.forbidden') });
    } finally {
      busy = false;
    }
  }

  function openPicker(row: RecordRow) {
    picking = row;
    search = row.serviceName;
    found = [];
    searched = false;
    void lookUp();
  }

  async function lookUp() {
    const q = search.trim();
    if (q.length === 0 || q.length > 200) return;
    try {
      const answer = await unwrap(
        api.GET('/denbi-srp/services/unlinked', {
          params: { query: { q, page: '0', pageSize: '10' } },
        }),
      );
      found = answer.result;
      searched = true;
    } catch (error) {
      failed = failureMessage(failureOf(error), t, { 403: t('admin.srp.forbidden') });
      picking = undefined;
    }
  }

  const matchKind = (row: RecordRow) =>
    row.match === 'exact'
      ? 'badge-success'
      : row.match === 'close'
        ? 'badge-warning'
        : 'badge-ghost';
</script>

<svelte:head><title>{t('admin.srp.title')}</title></svelte:head>

<div class="flex flex-col gap-8">
  <Breadcrumb items={[{ label: t('nav.section.admin') }, { label: t('admin.srp.title') }]} />
  <div class="flex flex-wrap items-baseline justify-between gap-4">
    <h1 class="text-2xl font-bold">{t('admin.srp.title')}</h1>
    <span class="flex flex-wrap gap-4">
      <a class="link" href={href(SRP_PATHS.mappings)}>{t('admin.srp.toMappings')}</a>
      <a class="link" href={href(SRP_PATHS.runs)}>{t('admin.srp.toRuns')}</a>
    </span>
  </div>
  <p class="max-w-prose">{t('admin.srp.lead')}</p>

  {#if failed}<Alert kind="error">{failed}</Alert>{/if}

  <section class="flex flex-col gap-4" aria-labelledby="records-title">
    <h2 id="records-title" class="text-xl font-semibold">{t('admin.srp.records.title')}</h2>
    {#if data.statuses.length > 0}
      <ul class="flex flex-wrap gap-2" aria-label={t('admin.srp.statuses')}>
        {#each data.statuses as row (row.status)}
          <li class="badge badge-outline">
            {t('admin.srp.statusCount', {
              status: row.status,
              records: row.records,
              open: row.open,
            })}
          </li>
        {/each}
      </ul>
    {/if}

    <form
      class="flex flex-wrap items-end gap-4"
      aria-label={t('admin.srp.filters')}
      onsubmit={(event) => event.preventDefault()}
    >
      <label class="form-control">
        <span class="label-text">{t('admin.srp.filter.state')}</span>
        <select
          class="select select-bordered select-sm"
          value={data.query.state}
          onchange={(event) =>
            go({ state: event.currentTarget.value as MatchingQuery['state'], page: 0 })}
        >
          {#each RECORD_STATES as state (state)}
            <option value={state}>{t(`admin.srp.state.${state}`)}</option>
          {/each}
        </select>
      </label>
      <label class="form-control">
        <span class="label-text">{t('admin.srp.filter.status')}</span>
        <select
          class="select select-bordered select-sm"
          value={data.query.status ?? ''}
          onchange={(event) => go({ status: event.currentTarget.value || undefined, page: 0 })}
        >
          <option value="">{t('admin.srp.any')}</option>
          {#each data.statuses as row (row.status)}
            <option value={row.status}>{row.status}</option>
          {/each}
        </select>
      </label>
    </form>

    {#if data.records.rows.length === 0}
      <p>
        {data.query.state === 'open'
          ? t('admin.srp.records.noneOpen')
          : t('admin.srp.records.none')}
      </p>
    {:else}
      <div class="overflow-x-auto">
        <table class="table">
          <caption class="sr-only">{t('admin.srp.records.title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('admin.srp.col.record')}</th>
              <th scope="col">{t('admin.srp.col.status')}</th>
              <th scope="col">{t('admin.srp.col.match')}</th>
              <th scope="col">{t('admin.srp.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {#each data.records.rows as row (row.srpId)}
              <tr>
                <th scope="row" class="align-top font-normal">
                  <span class="font-medium">{row.serviceName}</span>
                  <span class="block font-mono text-xs opacity-70">{row.srpId}</span>
                </th>
                <td class="align-top">
                  {row.status}
                  <span class="block text-xs opacity-70">
                    {row.action
                      ? t(`admin.srp.action.${row.action}`)
                      : t('admin.srp.action.unknown')}
                  </span>
                </td>
                <td class="align-top">
                  {#if row.link}
                    <span class="badge">{t(`admin.srp.decision.${row.link.decision}`)}</span>
                    {#if row.link.decision === 'linked'}
                      {#if row.link.service}
                        <a class="link block" href={href(`/services/${row.link.service.slug}`)}>
                          {row.link.service.name}
                        </a>
                      {:else}
                        <span class="block text-sm">{t('admin.srp.serviceGone')}</span>
                      {/if}
                    {/if}
                    <span class="block text-xs opacity-70">
                      <Time iso={row.link.decidedAt} />
                    </span>
                  {:else}
                    <span class="badge {matchKind(row)}">
                      {t(`admin.srp.match.${row.match ?? 'none'}`)}
                    </span>
                    {#if row.suggestions.length > 0}
                      <ul class="mt-2 flex flex-col gap-1">
                        {#each row.suggestions as suggestion (suggestion.id)}
                          <li class="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              class="btn btn-xs"
                              disabled={busy}
                              aria-label={t('admin.srp.sameAsNamed', {
                                record: row.serviceName,
                                service: suggestion.name,
                              })}
                              onclick={() => decide(row, 'linked', suggestion)}
                            >
                              {t('admin.srp.sameAs')}
                            </button>
                            <a class="link" href={href(`/services/${suggestion.slug}`)}>
                              {suggestion.name}
                            </a>
                            <span class="text-xs opacity-70">
                              {t('admin.srp.score', { score: suggestion.score.toFixed(2) })}
                            </span>
                          </li>
                        {/each}
                      </ul>
                    {/if}
                  {/if}
                </td>
                <td class="align-top">
                  <div class="flex flex-wrap gap-1">
                    {#if row.link}
                      <button
                        type="button"
                        class="btn btn-xs"
                        disabled={busy}
                        aria-label={t('admin.srp.undoNamed', { record: row.serviceName })}
                        onclick={() => undo(row)}
                      >
                        {t('admin.srp.undo')}
                      </button>
                    {/if}
                    <button
                      type="button"
                      class="btn btn-xs"
                      disabled={busy}
                      aria-label={t('admin.srp.otherNamed', { record: row.serviceName })}
                      onclick={() => openPicker(row)}
                    >
                      {t('admin.srp.otherService')}
                    </button>
                    {#if row.link?.decision !== 'new'}
                      <button
                        type="button"
                        class="btn btn-xs"
                        disabled={busy}
                        aria-label={t('admin.srp.newNamed', { record: row.serviceName })}
                        onclick={() => decide(row, 'new')}
                      >
                        {t('admin.srp.new')}
                      </button>
                    {/if}
                    {#if row.link?.decision !== 'ignored'}
                      <button
                        type="button"
                        class="btn btn-xs"
                        disabled={busy}
                        aria-label={t('admin.srp.ignoreNamed', { record: row.serviceName })}
                        onclick={() => decide(row, 'ignored')}
                      >
                        {t('admin.srp.ignore')}
                      </button>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <Pagination
        page={data.query.page}
        pageSize={RECORDS_PAGE_SIZE}
        total={data.records.total}
        onpage={(page: number) => void go({ page })}
      />
    {/if}
  </section>

  <section class="flex flex-col gap-4" aria-labelledby="unlinked-title">
    <h2 id="unlinked-title" class="text-xl font-semibold">{t('admin.srp.unlinked.title')}</h2>
    <p class="max-w-prose">{t('admin.srp.unlinked.lead', { count: data.unlinked.total })}</p>
    <form
      class="flex flex-wrap items-end gap-2"
      role="search"
      onsubmit={(event) => {
        event.preventDefault();
        void go({ q: reverseQuery.trim() || undefined, servicesPage: 0 });
      }}
    >
      <label class="form-control">
        <span class="label-text">{t('admin.srp.unlinked.search')}</span>
        <input
          class="input input-bordered input-sm"
          type="search"
          maxlength="200"
          bind:value={reverseQuery}
        />
      </label>
      <button type="submit" class="btn btn-sm">{t('admin.srp.unlinked.apply')}</button>
    </form>
    {#if data.unlinked.rows.length === 0}
      <p>{data.query.q ? t('admin.srp.unlinked.noneFound') : t('admin.srp.unlinked.none')}</p>
    {:else}
      <div class="overflow-x-auto">
        <table class="table">
          <caption class="sr-only">{t('admin.srp.unlinked.title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('admin.srp.col.service')}</th>
              <th scope="col">{t('admin.srp.col.provider')}</th>
              <th scope="col">{t('admin.srp.col.stage')}</th>
            </tr>
          </thead>
          <tbody>
            {#each data.unlinked.rows as service (service.id)}
              <tr>
                <th scope="row" class="font-normal">
                  <a class="link" href={href(`/services/${service.slug}`)}>{service.name}</a>
                </th>
                <td>{service.provider?.name ?? ''}</td>
                <td>{service.stage}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <Pagination
        page={data.query.servicesPage}
        pageSize={SERVICES_PAGE_SIZE}
        total={data.unlinked.total}
        onpage={(servicesPage: number) => void go({ servicesPage })}
      />
    {/if}
  </section>
</div>

<Dialog
  open={picking !== undefined}
  title={t('admin.srp.pick.title', { record: picking?.serviceName ?? '' })}
  onclose={() => (picking = undefined)}
>
  <form
    class="flex flex-wrap items-end gap-2"
    role="search"
    onsubmit={(event) => {
      event.preventDefault();
      void lookUp();
    }}
  >
    <label class="form-control grow">
      <span class="label-text">{t('admin.srp.pick.search')}</span>
      <input
        class="input input-bordered input-sm"
        type="search"
        maxlength="200"
        bind:value={search}
      />
    </label>
    <button type="submit" class="btn btn-sm">{t('admin.srp.pick.find')}</button>
  </form>
  <p class="mt-2 text-sm">{t('admin.srp.pick.hint')}</p>
  {#if searched && found.length === 0}
    <p class="mt-4">{t('admin.srp.pick.none')}</p>
  {:else if found.length > 0}
    <ul class="mt-4 flex flex-col gap-2">
      {#each found as service (service.id)}
        <li class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            class="btn btn-xs"
            disabled={busy || picking === undefined}
            onclick={() => picking && decide(picking, 'linked', service)}
          >
            {t('admin.srp.pick.link')}
          </button>
          <span>{service.name}</span>
          {#if service.provider}<span class="text-xs opacity-70">{service.provider.name}</span>{/if}
        </li>
      {/each}
    </ul>
  {/if}
</Dialog>
