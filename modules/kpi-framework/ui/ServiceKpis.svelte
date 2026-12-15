<script lang="ts">
  // The section "KPIs" of the service page: the KPI sets (the main one and any additional ones) with the necessity of each
  // indicator, and the indicators the service added. When the service has several sets, each row says which of them gave it
  // its necessity; with one set there is nothing to tell apart and the section looks as it always did. A main set that is only proposed
  // has a badge, and whoever may change the KPIs confirms it or makes another of the service's sets the main one. It reads from the
  // one `GET /kpi/services/{id}/kpis`; whether the caller may change them is the answer's `canEdit`, never a guess from a role.
  // Editing is the same editor as the wizard's, saved in one request.
  import { unwrap } from '@scorpion/contracts/client';
  import {
    Alert,
    failureMessage,
    failureOf,
    getShell,
    Icon,
    type ServiceSectionProps,
  } from '@scorpion/ui-kit';
  import { tick } from 'svelte';
  import KpiEditor from './KpiEditor.svelte';
  import type { Known, KpisValue } from './kpi-types.ts';
  import { necessitySets } from './rows.ts';
  import { labelOf, type Term } from './terms.ts';
  import { vocabularyTerms } from './vocabulary.ts';

  let { service }: ServiceSectionProps = $props();
  const { t, api, locale, toaster } = getShell();

  type Loaded = Awaited<ReturnType<typeof read>>;
  const read = (serviceId: string) =>
    unwrap(api.GET('/kpi/services/{id}/kpis', { params: { path: { id: serviceId } } }));

  let loaded = $state<Loaded>();
  let loadFailed = $state(false);
  let necessity = $state<Term[]>([]);
  let units = $state<Term[]>([]);

  $effect(() => {
    // Client only: the section fills in after the page, with the one call and the two vocabularies (kept per session).
    let current = true;
    loadFailed = false;
    read(service.id).then(
      (answer) => {
        if (current) loaded = answer;
      },
      () => {
        if (current) loadFailed = true;
      },
    );
    void vocabularyTerms(api, 'necessity').then(
      (terms) => (necessity = terms),
      () => {},
    );
    void vocabularyTerms(api, 'kpi.unit').then(
      (terms) => (units = terms),
      () => {},
    );
    return () => {
      current = false;
    };
  });

  // ----- editing --------------------------------------------------------------------------------------
  let editing = $state(false);
  let draft = $state<KpisValue>({ setId: null, additionalSetIds: [], extras: [] });
  let sets = $state<{ id: string; name: string }[]>([]);
  let busy = $state(false);
  let failed = $state<string>();
  let status = $state<string>();
  let statusLine = $state<HTMLElement>();
  let editButton = $state<HTMLElement>();
  let editor = $state<HTMLElement>();

  async function startEdit() {
    if (!loaded) return;
    failed = undefined;
    status = undefined;
    choosing = false;
    const own = [...(loaded.set ? [loaded.set] : []), ...loaded.additionalSets];
    draft = {
      setId: loaded.set?.id ?? null,
      additionalSetIds: loaded.additionalSets.map((set) => set.id),
      extras: loaded.extras.map((row) => row.indicatorId),
    };
    try {
      const answer = await unwrap(
        api.GET('/kpi/sets', { params: { query: { page: '0', pageSize: '100' } } }),
      );
      // The service's own sets are always offered, also when the instance has more sets than one page.
      sets = [
        ...answer.result,
        ...own.filter((set) => !answer.result.some((row) => row.id === set.id)),
      ].map((row) => ({ id: row.id, name: row.name }));
    } catch {
      failed = t('kpi.section.setsFailed');
      return;
    }
    editing = true;
    await tick();
    editor?.focus();
  }

  async function cancel() {
    editing = false;
    await tick();
    editButton?.focus();
  }

  async function save() {
    busy = true;
    failed = undefined;
    try {
      loaded = await unwrap(
        api.PUT('/kpi/services/{id}/kpis', {
          params: { path: { id: service.id } },
          body: draft,
        }),
      );
      editing = false;
      status = t('kpi.section.saved');
      toaster.success(status);
      await tick();
      statusLine?.focus();
    } catch (error) {
      failed = failureMessage(failureOf(error), t, {
        403: t('kpi.section.forbidden'),
        404: t('kpi.section.gone'),
        409: t('kpi.section.conflict'),
      });
    } finally {
      busy = false;
    }
  }

  // ----- the proposed main set ------------------------------------------------------------------------
  let choosing = $state(false);
  let other = $state('');
  let otherSelect = $state<HTMLElement>();
  let chooseButton = $state<HTMLElement>();

  async function openChoice() {
    other = loaded?.additionalSets[0]?.id ?? '';
    choosing = true;
    await tick();
    otherSelect?.focus();
  }

  async function closeChoice() {
    choosing = false;
    await tick();
    chooseButton?.focus();
  }

  /** Confirms the main set, or makes another of the service's sets the confirmed main one. */
  async function confirmMain(setId: string) {
    busy = true;
    failed = undefined;
    status = undefined;
    try {
      loaded = await unwrap(
        api.POST('/kpi/services/{id}/kpis/main', {
          params: { path: { id: service.id } },
          body: { setId },
        }),
      );
      choosing = false;
      status = t('kpi.section.main.confirmed', { set: loaded.set?.name ?? '' });
      toaster.success(status);
      await tick();
      statusLine?.focus();
    } catch (error) {
      failed = failureMessage(failureOf(error), t, {
        403: t('kpi.section.forbidden'),
        404: t('kpi.section.gone'),
        422: t('kpi.section.main.changed'),
      });
    } finally {
      busy = false;
    }
  }

  const known = $derived<Known[]>(
    (loaded?.extras ?? []).map((row) => ({
      indicatorId: row.indicatorId,
      name: row.name,
      unit: row.unit,
    })),
  );
  const unitLabel = (key: string | null) => (key ? labelOf(units, key, locale()) : '');
  const headingId = $props.id();
</script>

<section class="flex flex-col gap-3" aria-labelledby={headingId} data-testid="service-kpis">
  <h2 id={headingId} class="text-xl font-semibold">{t('kpi.section.title')}</h2>

  {#if status}
    <p class="alert alert-success" role="status" tabindex="-1" bind:this={statusLine}>{status}</p>
  {/if}
  {#if failed}<Alert kind="error">{failed}</Alert>{/if}

  {#if loadFailed}
    <Alert kind="error">{t('kpi.section.loadFailed')}</Alert>
  {:else if !loaded}
    <p class="text-sm opacity-70" role="status">{t('kpi.section.loading')}</p>
  {:else if editing}
    <div tabindex="-1" bind:this={editor}>
      <KpiEditor
        id="service-kpis-editor"
        {sets}
        value={draft}
        {known}
        disabled={busy}
        onchange={(next: KpisValue) => (draft = next)}
      />
    </div>
    <div class="flex flex-wrap gap-2">
      <button type="button" class="btn btn-primary" disabled={busy} onclick={() => void save()}>
        {t('kpi.section.save')}
      </button>
      <button type="button" class="btn" disabled={busy} onclick={() => void cancel()}>
        {t('kpi.section.cancel')}
      </button>
    </div>
  {:else}
    <p>
      {#if loaded.set}
        <span class="font-medium">
          {loaded.additionalSets.length > 0 ? t('kpi.section.mainSet') : t('kpi.section.set')}
        </span>
        {loaded.set.name}
      {:else}
        <span class="opacity-70">{t('kpi.section.noSet')}</span>
      {/if}
    </p>
    {#if loaded.set && loaded.main === 'proposed'}
      <div class="flex flex-col gap-2" data-testid="main-proposed">
        <div class="flex flex-wrap items-center gap-2">
          <span class="badge badge-warning h-auto gap-1 py-1">
            <Icon name="info" size={14} />
            {t('kpi.section.main.proposed', { set: loaded.set.name })}
          </span>
          {#if loaded.canEdit}
            {@const main = loaded.set}
            <button
              type="button"
              class="btn btn-sm"
              disabled={busy}
              aria-label={t('kpi.section.main.confirmNamed', { set: main.name })}
              onclick={() => void confirmMain(main.id)}
            >
              {t('kpi.section.main.confirm')}
            </button>
            {#if loaded.additionalSets.length > 0 && !choosing}
              <button
                type="button"
                class="btn btn-sm"
                disabled={busy}
                bind:this={chooseButton}
                onclick={() => void openChoice()}
              >
                {t('kpi.section.main.another')}
              </button>
            {/if}
          {/if}
        </div>
        <p class="text-sm opacity-70">
          {loaded.canEdit ? t('kpi.section.main.helpEdit') : t('kpi.section.main.help')}
        </p>
        {#if choosing}
          <div class="flex flex-wrap items-end gap-2">
            <div class="flex flex-col gap-1">
              <label class="text-sm font-medium" for="{headingId}-main">
                {t('kpi.section.main.choose')}
              </label>
              <select
                id="{headingId}-main"
                class="select select-bordered"
                disabled={busy}
                bind:this={otherSelect}
                bind:value={other}
              >
                {#each loaded.additionalSets as set (set.id)}
                  <option value={set.id}>{set.name}</option>
                {/each}
              </select>
            </div>
            <button
              type="button"
              class="btn btn-primary"
              disabled={busy || !other}
              onclick={() => void confirmMain(other)}
            >
              {t('kpi.section.main.use')}
            </button>
            <button type="button" class="btn" disabled={busy} onclick={() => void closeChoice()}>
              {t('kpi.section.cancel')}
            </button>
          </div>
        {/if}
      </div>
    {/if}
    {#if loaded.additionalSets.length > 0}
      <p>
        <span class="font-medium">{t('kpi.section.additionalSets')}</span>
        {loaded.additionalSets.map((set) => set.name).join(', ')}
      </p>
    {/if}
    {#if loaded.rows.length > 0}
      <div class="overflow-x-auto">
        <table class="table table-sm">
          <caption class="sr-only">{t('kpi.section.title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('kpi.editor.col.name')}</th>
              <th scope="col">{t('kpi.editor.col.unit')}</th>
              <th scope="col">{t('kpi.editor.col.necessity')}</th>
              <th scope="col">{t('kpi.editor.col.source')}</th>
            </tr>
          </thead>
          <tbody>
            {#each loaded.rows as row (row.indicatorId)}
              <tr>
                <td>{row.name}</td>
                <td>{unitLabel(row.unit)}</td>
                <td>
                  <span class="badge badge-outline">
                    {labelOf(necessity, row.necessity, locale())}
                  </span>
                  {#if loaded.additionalSets.length > 0 && row.source === 'set'}
                    <span class="text-sm opacity-70">
                      {t('kpi.section.necessityFrom', {
                        sets: necessitySets(row, [loaded.set, ...loaded.additionalSets]).join(', '),
                      })}
                    </span>
                  {/if}
                </td>
                <td class="opacity-70">
                  {row.source === 'set' ? t('kpi.editor.source.set') : t('kpi.editor.source.extra')}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <p class="text-sm opacity-70">{t('kpi.section.empty')}</p>
    {/if}
    {#if loaded.canEdit}
      <div>
        <button
          type="button"
          class="btn btn-sm btn-primary"
          bind:this={editButton}
          onclick={() => void startEdit()}
        >
          {t('kpi.section.edit')}
        </button>
      </div>
    {/if}
  {/if}
</section>
