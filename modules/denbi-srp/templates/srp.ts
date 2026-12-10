// The template of denbi.srp (plan §9 item 3), contributed to `notify.template`: the notice to the approved members of a provider
// when the SRP sync changed the KPI set or the extra indicators of one of its services, because its categories changed in the
// Service Registration Platform. The category `srp-sync` is the one a person can switch the mail off in; the inbox item is
// always written.
//
// The mail names the service, the KPI set it has now and the one before, and the number of extras; it names nobody and carries
// no address beyond the recipient's own.
import { z } from '@scorpion/contracts';
import { defineTemplate } from '@scorpion/core-notifications/public';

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
    kpiSet: name,
    /** The set before, or `null` when the service had none. */
    previousSet: name.nullable(),
    /** `false` when only the extras changed. */
    setChanged: z.boolean(),
    extras: z.number().int().min(0).max(10_000),
    serviceUrl: z.url().max(2048),
  }),
  category: 'srp-sync',
  categoryDescription: CATEGORY,
  catalogue: {
    en: {
      subject: 'The KPIs of {service} changed',
      heading: 'New KPIs for {service}',
      'body.set':
        'The categories of {service} changed in the Service Registration Platform (SRP), so its KPI set is now {kpiSet} (before: {previousSet}).',
      'body.first':
        'The categories of {service} in the Service Registration Platform (SRP) give it the KPI set {kpiSet}.',
      'body.extras':
        'The categories of {service} changed in the Service Registration Platform (SRP); its KPI set stays {kpiSet}, and its extra indicators changed.',
      'body.count': 'Extra indicators from its other categories and your own choice: {extras}.',
      'body.history':
        'Past months keep the KPIs they had. Report the new KPIs from this month on. To change the categories, edit the service in the SRP.',
      action: 'Open {service}',
    },
    de: {
      subject: 'Die KPIs von {service} haben sich geändert',
      heading: 'Neue KPIs für {service}',
      'body.set':
        'Die Kategorien von {service} haben sich in der Service Registration Platform (SRP) geändert; sein KPI-Set ist jetzt {kpiSet} (vorher: {previousSet}).',
      'body.first':
        'Die Kategorien von {service} in der Service Registration Platform (SRP) geben ihm das KPI-Set {kpiSet}.',
      'body.extras':
        'Die Kategorien von {service} haben sich in der Service Registration Platform (SRP) geändert; sein KPI-Set bleibt {kpiSet}, seine zusätzlichen Indikatoren haben sich geändert.',
      'body.count':
        'Zusätzliche Indikatoren aus seinen anderen Kategorien und Ihrer eigenen Wahl: {extras}.',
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
      data.previousSet === null ? 'body.first' : data.setChanged ? 'body.set' : 'body.extras';
    return {
      subject: t('subject', vars),
      heading: t('heading', vars),
      blocks: [
        { kind: 'text', text: t(lead, vars) },
        { kind: 'text', text: t('body.count', vars) },
        { kind: 'text', text: t('body.history', vars) },
        { kind: 'action', label: t('action', vars), url: data.serviceUrl },
      ],
    };
  },
});

export const TEMPLATES = [kpisChanged];
