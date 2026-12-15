// The notice to the provider when the sync changed a service's KPI sets (plan §9 item 3; spec of M16d §5.3), written inside the record's
// transaction through core.notifications (ADR 0019): a record that rolls back sends nothing, a commit guarantees the mail is
// tried. The sync calls it only when the service's sets change, so a run that writes nothing, a change of metadata
// only, or a main set that is only proposed again sends none.
//
// Who gets it: the approved members of the service's provider (registry.organisations' `listApprovedMemberIdsAsSystem`, read at
// the moment of sending), since they submit its KPIs; never the sync's own account, and only an active account. Each gets an
// inbox item and, if the account has an address and has not switched the category off, a mail.
import { url } from '@scorpion/contracts';
import type { IdentityService } from '@scorpion/core-identity/public';
import type { NotificationsService } from '@scorpion/core-notifications/public';
import type { SettingsService } from '@scorpion/core-settings/public';
import type { DbTx, ModuleContext } from '@scorpion/kernel';
import type { OrganisationsPublic } from '@scorpion/registry-organisations/public';
import { KPIS_CHANGED_TEMPLATE } from '../templates/srp.ts';

/** The user preference that picks a person's language (registered by core.notifications). */
const LOCALE_PREFERENCE = 'notifications.locale';

export interface NoticeDeps {
  identity: Pick<IdentityService, 'users'>;
  notifications: Pick<NotificationsService, 'enqueueTemplate'>;
  settings: Pick<SettingsService, 'getUserPreference'>;
  organisations: Pick<OrganisationsPublic, 'listApprovedMemberIdsAsSystem'>;
}

export interface KpiNotice {
  serviceId: string;
  serviceName: string;
  /** The provider the service has after the record's write. */
  providerId: string | undefined;
  /** The main KPI set. */
  kpiSet: string;
  /** The main set's name before, `null` when the service had none. */
  previousSet: string | null;
  /** Whether the main set is another one than before. */
  setChanged: boolean;
  /** The names of the additional sets, in the SRP's order. */
  additionalSets: readonly string[];
  /** Whether the main set is only proposed now, so a person has to confirm it. */
  mainProposed: boolean;
  /** Whether a main set that a person had confirmed was replaced, because no category of the record gives it any more. */
  confirmedReplaced: boolean;
  /** The indicators people added to the service that none of its sets contains. */
  extras: number;
  /** The sync's account; never a recipient. */
  actorId: string;
}

export interface KpiNoticeSender {
  /** Returns how many people were written to (for a test and a log line, never their ids). */
  notify(tx: DbTx, notice: KpiNotice): Promise<number>;
}

const clip = (text: string) => (text.length > 200 ? `${text.slice(0, 199)}…` : text);

export function createKpiNotice(
  ctx: Pick<ModuleContext, 'config'>,
  deps: NoticeDeps,
): KpiNoticeSender {
  const page = (path: string) => `${ctx.config.ORIGIN}${url(ctx.config.BASE_PATH, path)}`;
  return {
    async notify(tx, notice) {
      if (notice.providerId === undefined) return 0;
      const members = new Set(
        await deps.organisations.listApprovedMemberIdsAsSystem(notice.providerId),
      );
      members.delete(notice.actorId);
      if (members.size === 0) return 0;
      const known = await deps.identity.users.findByIds([...members]);
      let written = 0;
      for (const userId of [...members].sort()) {
        const user = known.get(userId);
        // A deactivated, rejected or deleted account gets nothing.
        if (!user || user.status !== 'active' || user.deletedAt !== null) continue;
        const locale = await deps.settings.getUserPreference(userId, LOCALE_PREFERENCE);
        await deps.notifications.enqueueTemplate(tx, {
          template: KPIS_CHANGED_TEMPLATE,
          data: {
            service: clip(notice.serviceName),
            kpiSet: clip(notice.kpiSet),
            previousSet: notice.previousSet === null ? null : clip(notice.previousSet),
            setChanged: notice.setChanged,
            additionalSets: notice.additionalSets.map(clip),
            mainProposed: notice.mainProposed,
            confirmedReplaced: notice.confirmedReplaced,
            extras: notice.extras,
            serviceUrl: page(`/services/${notice.serviceId}`),
          },
          recipient: { ...(user.email ? { address: user.email } : {}), userId },
          inApp: true,
          ...(typeof locale === 'string' && { locale }),
        });
        written++;
      }
      return written;
    },
  };
}
