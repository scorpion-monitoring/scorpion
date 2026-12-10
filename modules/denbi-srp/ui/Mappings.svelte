<script lang="ts">
  // Administration, SRP mappings (plan §9 item 1): the host institute labels, service centers and SRP categories that the last
  // run saw without a mapping, each with the records that use it and a picker. A picker saves one row of the module's settings
  // through core.settings (`PUT /settings/denbi.srp`) with the version this page read: when someone saved meanwhile, the save is
  // refused (409) and the page reloads. The server checks that an institute names a provider and a center a consortium (422).
  // Creating an organisation is not done here: the page links to the organisation form.
  import {
    Alert,
    Breadcrumb,
    Dialog,
    failureMessage,
    failureOf,
    getShell,
    Time,
  } from '@scorpion/ui-kit';
  import { unwrap } from '@scorpion/contracts/client';
  import {
    SETTINGS_MODULE,
    withMapping,
    type MappingList,
    type MappingsData,
    type MappingState,
  } from './loaders.ts';
  import { SRP_PATHS } from './routes.ts';

  let { data }: { data: MappingsData } = $props();
  const { t, href, api, refresh, toaster } = getShell();

  /** What the organisation picker maps: an institute label to a provider, or a center to a consortium. */
  interface Picking {
    list: 'institutes' | 'serviceCenters';
    key: string;
    name: string;
    type: 'provider' | 'consortium';
  }

  let busy = $state(false);
  let failed = $state<string>();
  let picking = $state<Picking>();
  let search = $state('');
  let found = $state<{ id: string; name: string; abbreviation: string }[]>([]);
  let searched = $state(false);
  // The KPI set chosen per category, before it is saved.
  let chosen = $state<Record<number, string>>({});

  const settingsPath = href(`/admin/settings/${SETTINGS_MODULE}`);
  const newOrganisationPath = href('/admin/organisations/new');

  async function save(list: MappingList, key: string | number, target: string, name: string) {
    busy = true;
    failed = undefined;
    try {
      await unwrap(
        api.PUT('/settings/{module}', {
          params: { path: { module: SETTINGS_MODULE } },
          body: {
            version: data.settings.version,
            values: withMapping(data.settings.values, list, key, target),
          },
        }),
      );
      toaster.success(t('admin.srp.mappings.saved', { name }));
      picking = undefined;
      await refresh();
    } catch (error) {
      const failure = failureOf(error);
      failed = failureMessage(failure, t, {
        403: t('admin.srp.mappings.forbidden'),
        409: t('admin.srp.mappings.stale'),
      });
      if (failure.status === 409) await refresh();
    } finally {
      busy = false;
    }
  }

  function openPicker(next: Picking) {
    picking = next;
    search = next.list === 'institutes' ? next.name : '';
    found = [];
    searched = false;
    if (search) void lookUp();
  }

  async function lookUp() {
    const q = search.trim();
    if (!picking || q.length > 100) return;
    try {
      const answer = await unwrap(
        api.GET('/organisations', {
          params: {
            query: { ...(q ? { q } : {}), type: picking.type, page: '0', pageSize: '10' },
          },
        }),
      );
      found = answer.result.map(({ id, name, abbreviation }) => ({ id, name, abbreviation }));
      searched = true;
    } catch (error) {
      failed = failureMessage(failureOf(error), t, {});
      picking = undefined;
    }
  }

  const stateBadge = (state: MappingState) =>
    state === 'invalid' ? 'badge-error' : 'badge-warning';
</script>

<svelte:head><title>{t('admin.srp.mappings.title')}</title></svelte:head>

<div class="flex flex-col gap-8">
  <Breadcrumb
    items={[
      { label: t('nav.section.admin') },
      { label: t('admin.srp.title'), href: href(SRP_PATHS.matching) },
      { label: t('admin.srp.mappings.title') },
    ]}
  />
  <h1 class="text-2xl font-bold">{t('admin.srp.mappings.title')}</h1>
  <p class="max-w-prose">{t('admin.srp.mappings.lead')}</p>

  {#if failed}<Alert kind="error">{failed}</Alert>{/if}

  {#if data.warnings.newServiceStage !== null}
    <Alert kind="warning">
      {t(
        data.warnings.newServiceStage === 1
          ? 'admin.srp.mappings.warn.stage.one'
          : 'admin.srp.mappings.warn.stage.other',
        { records: data.warnings.newServiceStage },
      )}
      <a class="link" href={settingsPath}>{t('admin.srp.mappings.toSettings')}</a>
    </Alert>
  {/if}
  {#if data.warnings.contactType !== null}
    <Alert kind="warning">
      {t(
        data.warnings.contactType === 1
          ? 'admin.srp.mappings.warn.contact.one'
          : 'admin.srp.mappings.warn.contact.other',
        { records: data.warnings.contactType },
      )}
      <a class="link" href={settingsPath}>{t('admin.srp.mappings.toSettings')}</a>
    </Alert>
  {/if}

  {#if data.run === null}
    <p>{t('admin.srp.mappings.noRun')}</p>
  {:else}
    <p class="text-sm">
      {t(`admin.srp.mappings.from.${data.run.mode}`)}
      <Time iso={data.run.finishedAt} />
    </p>

    <section class="flex flex-col gap-4" aria-labelledby="institutes-title">
      <h2 id="institutes-title" class="text-xl font-semibold">
        {t('admin.srp.mappings.institutes')}
      </h2>
      {#if data.institutes.length === 0}
        <p>{t('admin.srp.mappings.institutes.none')}</p>
      {:else}
        <div class="overflow-x-auto">
          <table class="table">
            <caption class="sr-only">{t('admin.srp.mappings.institutes')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.srp.mappings.col.label')}</th>
                <th scope="col">{t('admin.srp.mappings.col.records')}</th>
                <th scope="col">{t('admin.srp.mappings.col.state')}</th>
                <th scope="col">{t('admin.srp.mappings.col.map')}</th>
              </tr>
            </thead>
            <tbody>
              {#each data.institutes as row (row.label)}
                <tr>
                  <th scope="row" class="font-normal">{row.label}</th>
                  <td>{row.records}</td>
                  <td>
                    <span class="badge {stateBadge(row.state)}">
                      {t(`admin.srp.mappings.state.${row.state}`)}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={busy}
                      aria-label={t('admin.srp.mappings.pickProviderNamed', { name: row.label })}
                      onclick={() =>
                        openPicker({
                          list: 'institutes',
                          key: row.label,
                          name: row.label,
                          type: 'provider',
                        })}
                    >
                      {t('admin.srp.mappings.pickProvider')}
                    </button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>

    <section class="flex flex-col gap-4" aria-labelledby="centers-title">
      <h2 id="centers-title" class="text-xl font-semibold">{t('admin.srp.mappings.centers')}</h2>
      {#if data.serviceCenters.length === 0}
        <p>{t('admin.srp.mappings.centers.none')}</p>
      {:else}
        <div class="overflow-x-auto">
          <table class="table">
            <caption class="sr-only">{t('admin.srp.mappings.centers')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.srp.mappings.col.center')}</th>
                <th scope="col">{t('admin.srp.mappings.col.records')}</th>
                <th scope="col">{t('admin.srp.mappings.col.state')}</th>
                <th scope="col">{t('admin.srp.mappings.col.map')}</th>
              </tr>
            </thead>
            <tbody>
              {#each data.serviceCenters as row (row.id)}
                <tr>
                  <th scope="row" class="font-normal">
                    {row.shortName ?? row.id}
                    {#if row.shortName}<span class="block text-xs opacity-70">{row.id}</span>{/if}
                  </th>
                  <td>{row.records}</td>
                  <td>
                    <span class="badge {stateBadge(row.state)}">
                      {t(`admin.srp.mappings.state.${row.state}`)}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={busy}
                      aria-label={t('admin.srp.mappings.pickConsortiumNamed', {
                        name: row.shortName ?? row.id,
                      })}
                      onclick={() =>
                        openPicker({
                          list: 'serviceCenters',
                          key: row.id,
                          name: row.shortName ?? row.id,
                          type: 'consortium',
                        })}
                    >
                      {t('admin.srp.mappings.pickConsortium')}
                    </button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>

    <section class="flex flex-col gap-4" aria-labelledby="categories-title">
      <h2 id="categories-title" class="text-xl font-semibold">
        {t('admin.srp.mappings.categories')}
      </h2>
      <p class="max-w-prose text-sm">{t('admin.srp.mappings.categories.lead')}</p>
      {#if data.categories.length === 0}
        <p>{t('admin.srp.mappings.categories.none')}</p>
      {:else}
        <div class="overflow-x-auto">
          <table class="table">
            <caption class="sr-only">{t('admin.srp.mappings.categories')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.srp.mappings.col.category')}</th>
                <th scope="col">{t('admin.srp.mappings.col.records')}</th>
                <th scope="col">{t('admin.srp.mappings.col.state')}</th>
                <th scope="col">{t('admin.srp.mappings.col.kpiSet')}</th>
              </tr>
            </thead>
            <tbody>
              {#each data.categories as row (row.id)}
                <tr>
                  <th scope="row" class="font-normal">
                    {row.name}
                    <span class="block text-xs opacity-70">
                      {t('admin.srp.mappings.categoryId', { id: row.id })}
                    </span>
                  </th>
                  <td>{row.records}</td>
                  <td>
                    <span class="badge {stateBadge(row.state)}">
                      {t(`admin.srp.mappings.state.${row.state}`)}
                    </span>
                  </td>
                  <td>
                    <form
                      class="flex flex-wrap items-center gap-2"
                      onsubmit={(event) => {
                        event.preventDefault();
                        const slug = chosen[row.id];
                        if (slug) void save('categorySets', row.id, slug, row.name);
                      }}
                    >
                      <select
                        class="select select-bordered select-sm"
                        aria-label={t('admin.srp.mappings.kpiSetFor', { name: row.name })}
                        value={chosen[row.id] ?? ''}
                        onchange={(event) => (chosen[row.id] = event.currentTarget.value)}
                      >
                        <option value="">{t('admin.srp.mappings.chooseSet')}</option>
                        {#each data.kpiSets as set (set.slug)}
                          <option value={set.slug}>{set.name} ({set.slug})</option>
                        {/each}
                      </select>
                      <button type="submit" class="btn btn-sm" disabled={busy || !chosen[row.id]}>
                        {t('admin.srp.mappings.save')}
                      </button>
                    </form>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>
  {/if}
</div>

<Dialog
  open={picking !== undefined}
  title={picking
    ? t(
        picking.type === 'provider'
          ? 'admin.srp.mappings.pick.provider'
          : 'admin.srp.mappings.pick.consortium',
        { name: picking.name },
      )
    : ''}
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
      <span class="label-text">{t('admin.srp.mappings.pick.search')}</span>
      <input
        class="input input-bordered input-sm"
        type="search"
        maxlength="100"
        bind:value={search}
      />
    </label>
    <button type="submit" class="btn btn-sm">{t('admin.srp.pick.find')}</button>
  </form>
  {#if searched && found.length === 0}
    <p class="mt-4">{t('admin.srp.mappings.pick.none')}</p>
  {:else if found.length > 0}
    <ul class="mt-4 flex flex-col gap-2">
      {#each found as organisation (organisation.id)}
        <li class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            class="btn btn-xs"
            disabled={busy || picking === undefined}
            aria-label={t('admin.srp.mappings.pick.chooseNamed', { name: organisation.name })}
            onclick={() =>
              picking && save(picking.list, picking.key, organisation.id, picking.name)}
          >
            {t('admin.srp.mappings.pick.choose')}
          </button>
          <span>{organisation.name}</span>
          <span class="text-xs opacity-70">{organisation.abbreviation}</span>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="mt-4 text-sm">
    {t('admin.srp.mappings.pick.missing')}
    <a class="link" href={newOrganisationPath}>{t('admin.srp.mappings.pick.create')}</a>
  </p>
</Dialog>
