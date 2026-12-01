// The resource policy of the scoped permissions of kpi.ingestion (ADR-0041 Decision 4 and "Amended: deleting a month"), contributed to
// the registry `authz.resourcePolicy`. One entry for the resource type `service`, with one question per permission:
//
// - `kpi.ingestion.measurement.submit`: is the person an approved **member** of the service's provider (`isProviderMemberAsSystem`)?
// - `kpi.ingestion.measurement.delete-month`: is the person an approved **manager** of it (`isProviderManagerAsSystem`)?
//
// Both questions are asked of registry.services, which owns the provider links, so each rule is written once. The policy asks at EVERY
// call and keeps nothing, so a member who left or a manager who was demoted is refused at the next call. It only adds access and grants
// no other permission; Admin needs no entry (core.authz resolves every declared permission for the role).
import { z } from '@scorpion/contracts';
import { PERMISSION_DELETE_MONTH, PERMISSION_SUBMIT, RESOURCE_SERVICE } from './permissions.ts';

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/** A read of `registry.services/public`: does this person hold that place at the provider of this service? */
type ProviderQuestion = (userId: string, serviceId: string) => Promise<boolean>;

export interface ServicePolicyDeps {
  /** `isProviderMemberAsSystem`, reached through a function because the service exists only once the module starts. */
  isProviderMember: () => ProviderQuestion;
  /** `isProviderManagerAsSystem`, the same way. */
  isProviderManager: () => ProviderQuestion;
}

export function servicePolicy(deps: ServicePolicyDeps) {
  // The permission and the question that decides it. A permission that is not here is not this policy's to give.
  const questions: ReadonlyMap<string, () => ProviderQuestion> = new Map([
    [PERMISSION_SUBMIT, deps.isProviderMember],
    [PERMISSION_DELETE_MONTH, deps.isProviderManager],
  ]);
  return {
    resourceType: RESOURCE_SERVICE,
    async allows(request: {
      actor: { userId: string };
      permission: string;
      resource: { type: string; id?: string | undefined };
    }): Promise<boolean> {
      const question = questions.get(request.permission);
      if (!question) return false;
      // A resource without a (valid) id names no service; the read would only say no.
      if (!request.resource.id || !isUuid(request.resource.id)) return false;
      return question()(request.actor.userId, request.resource.id);
    },
  };
}
