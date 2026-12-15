// The template of denbi.srp (plan §9 item 3; docs/kpi-multi-set-spec.md §5.3), contributed to `notify.template`: the notice to the
// approved members of a provider when the SRP sync changed the KPI sets of one of its services, so that they follow its categories
// in the Service Registration Platform. The category `srp-sync` is the one a person can switch the mail off in; the inbox item is
// always written.
//
// The mail names the service, its main KPI set (and the one before), its additional sets, whether the main set waits for a
// confirmation, and the number of extras; it names nobody and carries no address beyond the recipient's own. Its sentences do
// not say that the categories changed: the first run after M16d changes the sets of services whose categories are the same.
import { z } from '@scorpion/contracts';
import { defineTemplate } from '@scorpion/core-notifications/public';
import { MAX_ADDITIONAL_SETS } from '@scorpion/kpi-framework/public';

export const KPIS_CHANGED_TEMPLATE = 'denbi.srp.kpis-changed';

const CATEGORY = {
  en: 'Notices from the SRP sync: when the KPIs of one of your services follow a change of its categories in the SRP.',
  de: 'Hinweise der SRP-Synchronisation: wenn die KPIs eines Ihrer Dienste einer Änderung seiner Kategorien im SRP folgen.',
};

const name = z.string().min(1).max(200);

export const kpisChanged = defineTemplate({
  key: KPIS_CHANGED_TEMPLATE,
  // To the approved members of the service's provider, never to the sync's own account.
  schema: z.strictObject({
    service: name,
    /** The main KPI set. */
    kpiSet: name,
    /** The main set before, or `null` when the service had none. */
    previousSet: name.nullable(),
    /** `false` when the main set is the one before. */
    setChanged: z.boolean(),
    additionalSets: z.array(name).max(MAX_ADDITIONAL_SETS),
    /** The main set is a proposal that a person has to confirm. */
    mainProposed: z.boolean(),
    /** A main set that a person had confirmed was replaced. */
    confirmedReplaced: z.boolean(),
    extras: z.number().int().min(0).max(10_000),
    serviceUrl: z.url().max(2048),
  }),
  category: 'srp-sync',
  categoryDescription: CATEGORY,
  catalogue: {
    en: {
      subject: 'The KPIs of {service} changed',
      heading: 'New KPIs for {service}',
      'body.first':
        'The categories of {service} in the Service Registration Platform (SRP) give it the main KPI set {kpiSet}.',
      'body.set':
        'The KPI sets of {service} follow its categories in the Service Registration Platform (SRP). Its main KPI set is now {kpiSet} (before: {previousSet}).',
      'body.replaced':
        'The confirmed main KPI set of {service}, {previousSet}, no longer belongs to one of its categories in the Service Registration Platform (SRP). We proposed {kpiSet} instead.',
      'body.additional':
        'The KPI sets of {service} follow its categories in the Service Registration Platform (SRP) and changed. Its main KPI set stays {kpiSet}.',
      'body.proposed':
        'The main KPI set gives {service} its headline figure. {kpiSet} is only proposed: a manager of the provider can confirm it or choose another of its KPI sets.',
      'body.sets': 'Additional KPI sets:',
      'body.noSets': 'It has no additional KPI sets.',
      'body.union':
        'The service reports the KPIs of all its KPI sets. A KPI that several sets contain has the strongest necessity any of them gives it, so a KPI that was optional can be recommended or mandatory now.',
      'body.count': 'Indicators added to the service beyond its KPI sets: {extras}.',
      'body.history':
        'Past months keep the KPIs they had. Report the new KPIs from this month on. To change the categories, edit the service in the SRP.',
      action: 'Open {service}',
    },
    de: {
      subject: 'Die KPIs von {service} haben sich geändert',
      heading: 'Neue KPIs für {service}',
      'body.first':
        'Die Kategorien von {service} in der Service Registration Platform (SRP) geben ihm das Haupt-KPI-Set {kpiSet}.',
      'body.set':
        'Die KPI-Sets von {service} folgen seinen Kategorien in der Service Registration Platform (SRP). Sein Haupt-KPI-Set ist jetzt {kpiSet} (vorher: {previousSet}).',
      'body.replaced':
        'Das bestätigte Haupt-KPI-Set von {service}, {previousSet}, gehört zu keiner seiner Kategorien in der Service Registration Platform (SRP) mehr. Wir haben stattdessen {kpiSet} vorgeschlagen.',
      'body.additional':
        'Die KPI-Sets von {service} folgen seinen Kategorien in der Service Registration Platform (SRP) und haben sich geändert. Sein Haupt-KPI-Set bleibt {kpiSet}.',
      'body.proposed':
        'Das Haupt-KPI-Set gibt {service} seine wichtigste Kennzahl. {kpiSet} ist nur vorgeschlagen: Eine Person, die den Anbieter verwaltet, kann es bestätigen oder ein anderes seiner KPI-Sets wählen.',
      'body.sets': 'Weitere KPI-Sets:',
      'body.noSets': 'Es hat keine weiteren KPI-Sets.',
      'body.union':
        'Der Dienst meldet die KPIs aller seiner KPI-Sets. Ein KPI, das mehrere Sets enthalten, hat die stärkste Verbindlichkeit, die eines von ihnen ihm gibt. Ein bisher optionales KPI kann deshalb jetzt empfohlen oder verpflichtend sein.',
      'body.count':
        'Indikatoren, die dem Dienst über seine KPI-Sets hinaus hinzugefügt wurden: {extras}.',
      'body.history':
        'Vergangene Monate behalten ihre KPIs. Melden Sie die neuen KPIs ab diesem Monat. Die Kategorien ändern Sie im SRP.',
      action: '{service} öffnen',
    },
  },
  content: (data, { t }) => {
    const vars = {
      service: data.service,
      kpiSet: data.kpiSet,
      previousSet: data.previousSet ?? '',
      extras: String(data.extras),
    };
    const lead =
      data.previousSet === null
        ? 'body.first'
        : data.confirmedReplaced
          ? 'body.replaced'
          : data.setChanged
            ? 'body.set'
            : 'body.additional';
    const text = (key: string) => ({ kind: 'text' as const, text: t(key, vars) });
    return {
      subject: t('subject', vars),
      heading: t('heading', vars),
      blocks: [
        text(lead),
        ...(data.mainProposed ? [text('body.proposed')] : []),
        ...(data.additionalSets.length > 0
          ? [text('body.sets'), { kind: 'list' as const, items: data.additionalSets }]
          : [text('body.noSets')]),
        ...(data.additionalSets.length > 0 ? [text('body.union')] : []),
        text('body.count'),
        text('body.history'),
        { kind: 'action', label: t('action', vars), url: data.serviceUrl },
      ],
    };
  },
});

export const TEMPLATES = [kpisChanged];
