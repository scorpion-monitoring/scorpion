// The resource policy of the scoped permissions of bibliometrics (ADR-0056 Decision 4 and "Amended: the provider opts in"),
// contributed to the registry `authz.resourcePolicy`. One entry for the resource type `service`, with one question per permission:
//
// - `bibliometrics.publication.write`: is the person an approved **member** of the service's provider (`isProviderMemberAsSystem`)?
// - `bibliometrics.retrieval.manage`: is the person an approved **manager** of it (`isProviderManagerAsSystem`)?
//
// Both are asked of registry.services, which owns the provider links, at EVERY call; nothing is kept, so a member who left or a
// manager who was demoted is refused at the next call. It only adds access; Admin needs no entry.
import { z } from '@scorpion/contracts';
import { PERMISSION_RETRIEVAL, PERMISSION_WRITE, RESOURCE_SERVICE } from './permissions.ts';

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/** A read of `registry.services/public`: does this person hold that place at the provider of this service? */
type ProviderQuestion = (userId: string, serviceId: string) => Promise<boolean>;

export interface WritePolicyDeps {
  /** `isProviderMemberAsSystem`, reached through a function because the service exists only once the module starts. */
  isProviderMember: () => ProviderQuestion;
  /** `isProviderManagerAsSystem`, the same way. */
  isProviderManager: () => ProviderQuestion;
}

export function writePolicy(deps: WritePolicyDeps) {
  // The permission and the question that decides it. A permission that is not here is not this policy's to give.
  const questions: ReadonlyMap<string, () => ProviderQuestion> = new Map([
    [PERMISSION_WRITE, deps.isProviderMember],
    [PERMISSION_RETRIEVAL, deps.isProviderManager],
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
      if (!request.resource.id || !isUuid(request.resource.id)) return false;
      return question()(request.actor.userId, request.resource.id);
    },
  };
}
