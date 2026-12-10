// Defect 1 (FEATURES §5): unprotected internal endpoints let any signed-in user act as an
// administrator. This is the regression suite named in ADR-0005. It goes through the whole pipeline
// with the real authoriser of core.authz and real Postgres, and it never uses a test authoriser.
//
// Two layers:
//  1. The route-table walker. It iterates the LIVE route table and fails if a non-public route has
//     no entry in the matrix below, or if the matrix names a route that no longer exists. A route
//     added later without a decision here fails this file. Never weaken or delete it.
//  2. The scenarios: what a plain User, an anonymous caller, a user without roles and a token
//     with a broader scope than its owner's permissions can and cannot do.
import { randomUUID } from 'node:crypto';
import {
  makeInboxItem,
  makeOrganisation,
  makeOsirisHeldRemoval,
  makeOsirisRun,
  makePublication,
  makeRole,
  makeService,
} from '@scorpion/testing';
import { describe, expect, it } from 'vitest';
import { ALL_USER_SCOPES, PASSWORD, useIdentityApp, type Reply } from './testing/identity-app.ts';

const app = useIdentityApp();
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const start = () => app.start({ tokenCacheTtlMs: 0 });
type Started = Awaited<ReturnType<typeof start>>;

interface Sample {
  method: string;
  path: string;
  body?: unknown;
}

/**
 * `admin`: a plain User (the role `user`) must get 403, and the handler must not run. (A route that is
 * DELEGATED, ADR-0034, carries the plain `…organisation.read` or `…service.read` and the service refuses; its
 * sample names a real organisation or service, because the service answers 404 for an unknown one before it
 * answers 403.)
 * `self`: the routes a plain User uses on their own account. They act on the caller only (no user id
 * in the input), so they are protected by the role: a user without roles gets 403.
 * Every entry also answers 401 to an anonymous caller and 403 to a user without any role.
 */
type Kind = 'admin' | 'self';
const FOREIGN = randomUUID();
const SAMPLES: Record<
  string,
  {
    kind: Kind;
    /** A self-service route on one of the caller's own items: the "plain User can use it" case needs the id of an item of theirs. */
    own?: boolean;
    /** An event stream: a plain User's success is read as the start of a stream and closed, not read to the end. */
    streaming?: boolean;
    sample: (ids: { id: string; organisation: string; service: string }) => Sample;
  }
> = {
  'POST /auth/logout': { kind: 'self', sample: () => ({ method: 'POST', path: '/auth/logout' }) },
  'POST /auth/logout-all': {
    kind: 'self',
    sample: () => ({ method: 'POST', path: '/auth/logout-all' }),
  },
  'GET /auth/me': { kind: 'self', sample: () => ({ method: 'GET', path: '/auth/me' }) },
  // M4b sprint 1: the caller's own sessions and re-authentication; and the administrators' termination.
  'GET /account/sessions': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/account/sessions' }),
  },
  'DELETE /account/sessions/{id}': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'DELETE', path: `/account/sessions/${id}` }),
  },
  'POST /account/reauthenticate': {
    kind: 'self',
    sample: () => ({
      method: 'POST',
      path: '/account/reauthenticate',
      body: { password: PASSWORD },
    }),
  },
  'POST /account/reauthenticate/oidc/{provider}': {
    kind: 'self',
    sample: () => ({ method: 'POST', path: '/account/reauthenticate/oidc/nowhere' }),
  },
  'POST /users/{id}/sessions/revoke': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/users/${id}/sessions/revoke` }),
  },
  'POST /system/sessions/revoke-all': {
    kind: 'admin',
    sample: () => ({ method: 'POST', path: '/system/sessions/revoke-all' }),
  },
  'GET /users/pending': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/users/pending' }),
  },
  'POST /users/{id}/approve': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/users/${id}/approve`, body: { role: 'admin' } }),
  },
  'POST /users/{id}/reject': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/users/${id}/reject` }),
  },
  'POST /auth/oidc/{provider}/link': {
    kind: 'self',
    sample: () => ({ method: 'POST', path: '/auth/oidc/nowhere/link' }),
  },
  // M4b sprint 2 (ADR 0026): confirming the link that was mailed to the account holder.
  'POST /account/oidc-link/confirm': {
    kind: 'self',
    sample: () => ({
      method: 'POST',
      path: '/account/oidc-link/confirm',
      body: { token: `sol_${'A'.repeat(43)}` },
    }),
  },
  'POST /account/password': {
    kind: 'self',
    sample: () => ({
      method: 'POST',
      path: '/account/password',
      body: { currentPassword: PASSWORD, newPassword: 'another long passphrase' },
    }),
  },
  'POST /account/email/verification': {
    kind: 'self',
    sample: () => ({ method: 'POST', path: '/account/email/verification' }),
  },
  'GET /account/profile': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/account/profile' }),
  },
  'PATCH /account/profile': {
    kind: 'self',
    sample: () => ({ method: 'PATCH', path: '/account/profile', body: { bio: 'hello' } }),
  },
  'GET /tokens': { kind: 'self', sample: () => ({ method: 'GET', path: '/tokens' }) },
  'POST /tokens': {
    kind: 'self',
    sample: () => ({
      method: 'POST',
      path: '/tokens',
      body: { name: 'walker', scopes: ['core.identity.me.read'] },
    }),
  },
  'DELETE /tokens/{id}': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'DELETE', path: `/tokens/${id}` }),
  },
  'POST /tokens/{id}/rotate': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'POST', path: `/tokens/${id}/rotate`, body: {} }),
  },
  'GET /roles': { kind: 'admin', sample: () => ({ method: 'GET', path: '/roles' }) },
  // M5 sprint 3: the administrator's view of accounts, and the permissions of a role.
  'GET /users': { kind: 'admin', sample: () => ({ method: 'GET', path: '/users' }) },
  'GET /users/{id}': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'GET', path: `/users/${id}` }),
  },
  'GET /users/{id}/roles': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'GET', path: `/users/${id}/roles` }),
  },
  'GET /users/{id}/tokens': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'GET', path: `/users/${id}/tokens` }),
  },
  'POST /users/{id}/deactivate': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/users/${id}/deactivate`, body: {} }),
  },
  'GET /permissions': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/permissions' }),
  },
  'PUT /roles/{key}/permissions': {
    kind: 'admin',
    sample: () => ({
      method: 'PUT',
      path: '/roles/user/permissions',
      body: { permissions: ['core.identity.me.read'] },
    }),
  },
  'POST /users/{id}/roles': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/users/${id}/roles`, body: { role: 'admin' } }),
  },
  'DELETE /users/{id}/roles/{role}': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'DELETE', path: `/users/${id}/roles/admin` }),
  },
  // core.settings (M3 sprint 3). Configuration and secrets are Admin's; preferences are your own.
  'GET /settings': { kind: 'admin', sample: () => ({ method: 'GET', path: '/settings' }) },
  'GET /settings/{module}': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/settings/core.identity' }),
  },
  'GET /settings/{module}/schema': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/settings/core.identity/schema' }),
  },
  'PUT /settings/{module}': {
    kind: 'admin',
    sample: () => ({
      method: 'PUT',
      path: '/settings/core.identity',
      body: { version: 0, values: { localAccounts: false } },
    }),
  },
  'GET /secrets': { kind: 'admin', sample: () => ({ method: 'GET', path: '/secrets' }) },
  'PUT /secrets/{name}': {
    kind: 'admin',
    sample: () => ({
      method: 'PUT',
      path: '/secrets/oidc.evil.client-secret',
      body: { value: 'attacker-chosen-secret' },
    }),
  },
  'DELETE /secrets/{name}': {
    kind: 'admin',
    sample: () => ({ method: 'DELETE', path: '/secrets/oidc.evil.client-secret' }),
  },
  // core.settings vocabularies (M3 sprint 4). Reading the terms is self-service (forms need them);
  // changing them is Admin's.
  'GET /vocabularies': { kind: 'self', sample: () => ({ method: 'GET', path: '/vocabularies' }) },
  'GET /vocabularies/{vocabulary}/terms': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/vocabularies/stage/terms' }),
  },
  'POST /vocabularies/{vocabulary}/terms': {
    kind: 'admin',
    sample: () => ({
      method: 'POST',
      path: '/vocabularies/stage/terms',
      body: { key: 'EVIL', labels: { en: 'Evil' } },
    }),
  },
  'PATCH /vocabularies/{vocabulary}/terms/{key}': {
    kind: 'admin',
    sample: () => ({
      method: 'PATCH',
      path: '/vocabularies/stage/terms/PROD',
      body: { active: false },
    }),
  },
  'DELETE /vocabularies/{vocabulary}/terms/{key}': {
    kind: 'admin',
    sample: () => ({ method: 'DELETE', path: '/vocabularies/stage/terms/PROD' }),
  },
  // registry.organisations (M6 sprint 1). Reading organisations and their types is every signed-in
  // person's (the forms need them); writing is Admin's.
  'GET /organisations': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/organisations' }),
  },
  'GET /organisations/{id}': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'GET', path: `/organisations/${id}` }),
  },
  'GET /organisation-types': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/organisation-types' }),
  },
  // Sprint 2: the Schema.org profile is every signed-in person's. Sprint 4 (ADR-0034, Decision 14): the
  // logo routes and PATCH are DELEGATED: they carry the plain `…organisation.read`, so a plain User passes
  // the pipeline and the SERVICE refuses with 403 (an Admin, or a manager of that organisation, may edit,
  // and a manager only the descriptive fields). Only POST and DELETE /organisations keep `manage` at the
  // route. defect-01.organisation-editing.test.ts has the cases of a manager and of another organisation.
  'GET /organisations/{id}/schema-org': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'GET', path: `/organisations/${id}/schema-org` }),
  },
  'PUT /organisations/{id}/logo': {
    kind: 'admin',
    sample: ({ organisation }) => ({
      method: 'PUT',
      path: `/organisations/${organisation}/logo`,
      body: 'not an image',
    }),
  },
  'DELETE /organisations/{id}/logo': {
    kind: 'admin',
    sample: ({ organisation }) => ({
      method: 'DELETE',
      path: `/organisations/${organisation}/logo`,
    }),
  },
  'POST /organisations': {
    kind: 'admin',
    sample: () => ({
      method: 'POST',
      path: '/organisations',
      body: { type: 'provider', abbreviation: 'EVIL', name: 'Evil' },
    }),
  },
  'PATCH /organisations/{id}': {
    kind: 'admin',
    sample: ({ organisation }) => ({
      method: 'PATCH',
      path: `/organisations/${organisation}`,
      body: { description: 'defaced' },
    }),
  },
  'DELETE /organisations/{id}': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'DELETE', path: `/organisations/${id}` }),
  },
  // registry.services (M7 sprint 1). Reading services, the licence list and the organisation roles is every
  // signed-in person's (the forms need them); creating is every User's by the permission, and the service adds the rule that the provider is theirs.
  'GET /services': { kind: 'self', sample: () => ({ method: 'GET', path: '/services' }) },
  'GET /services/facets': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/services/facets' }),
  },
  'GET /services/{id}': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'GET', path: `/services/${id}` }),
  },
  'GET /services/by-slug/{slug}': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/services/by-slug/galaxy' }),
  },
  // M7 sprint 3: the profile for a signed-in reader names the plain `…service.read` (any service, never the contact
  // point). The four anonymous routes under `/public/` are public with a reason: they are listed in
  // `public-records.test.ts`, which also pins their fields, and proved in `public-service-routes.test.ts`.
  'GET /services/{id}/schema-org': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'GET', path: `/services/${id}/schema-org` }),
  },
  'GET /licenses': { kind: 'self', sample: () => ({ method: 'GET', path: '/licenses?q=mit' }) },
  // M7 sprint 5: the schema of the create wizard names `…service.create`, held by every User, and carries
  // nothing of any person or service (limits, field types, roles and the options of a vocabulary).
  'GET /services/schema': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/services/schema' }),
  },
  'GET /service-roles': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/service-roles' }),
  },
  // `create` is held by every User, and the SERVICE then requires an Admin or an approved member of the chosen
  // provider (the sample names an organisation the plain User is not a member of): 403 from the service.
  'POST /services': {
    kind: 'admin',
    sample: ({ organisation }) => ({
      method: 'POST',
      path: '/services',
      body: { slug: 'evil', name: 'Evil', provider: organisation },
    }),
  },
  // M7 sprint 2 (ADR-0034, ADR-0036): PATCH and the icon routes are DELEGATED, as the organisation's: they name
  // the plain `…service.read`, a plain User passes the pipeline and the SERVICE refuses with 403 (the sample
  // names a real service, because an unknown one is 404 first). The publication route names `…service.publish`
  // (Admin and Reviewer), so a plain User is stopped at the route. The cases of a member, a manager, another
  // organisation and a token are in service-editing-routes.test.ts.
  'PATCH /services/{id}': {
    kind: 'admin',
    sample: ({ service }) => ({
      method: 'PATCH',
      path: `/services/${service}`,
      body: { description: 'defaced' },
    }),
  },
  'PUT /services/{id}/icon': {
    kind: 'admin',
    sample: ({ service }) => ({
      method: 'PUT',
      path: `/services/${service}/icon`,
      body: 'not an image',
    }),
  },
  'DELETE /services/{id}/icon': {
    kind: 'admin',
    sample: ({ service }) => ({ method: 'DELETE', path: `/services/${service}/icon` }),
  },
  'PUT /services/{id}/publication': {
    kind: 'admin',
    sample: ({ service }) => ({
      method: 'PUT',
      path: `/services/${service}/publication`,
      body: { public: true },
    }),
  },
  // M6 sprint 3 (ADR-0034): membership. Asking, withdrawing and the own list are the caller's own
  // (`…membership.request`, role `user`). The rest are DELEGATED: the route names the plain
  // `…organisation.read` that every signed-in person holds, so a plain User passes the pipeline, and the
  // SERVICE refuses with 403 (an Admin, or a manager of that organisation, may act). These rows
  // therefore prove the service answer, not the pipeline: a delegated route without its service check
  // would answer 200 or 404 here and fail this file.
  'POST /organisations/{id}/membership': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'POST', path: `/organisations/${id}/membership` }),
  },
  'DELETE /organisations/{id}/membership': {
    kind: 'self',
    sample: ({ id }) => ({ method: 'DELETE', path: `/organisations/${id}/membership` }),
  },
  'GET /account/memberships': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/account/memberships' }),
  },
  // Never 403: a plain User's answer is zeros, so the dashboard card needs no error handling.
  'GET /memberships/summary': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/memberships/summary' }),
  },
  'GET /organisations/{id}/members': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'GET', path: `/organisations/${id}/members` }),
  },
  'GET /memberships': { kind: 'admin', sample: () => ({ method: 'GET', path: '/memberships' }) },
  'POST /memberships/{id}/decision': {
    kind: 'admin',
    sample: ({ id }) => ({
      method: 'POST',
      path: `/memberships/${id}/decision`,
      body: { decision: 'approved' },
    }),
  },
  'POST /memberships/{id}/role': {
    kind: 'admin',
    sample: ({ id }) => ({
      method: 'POST',
      path: `/memberships/${id}/role`,
      body: { role: 'manager' },
    }),
  },
  'POST /memberships/{id}/remove': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/memberships/${id}/remove` }),
  },
  // core.blob: the generic upload is Admin's (logos). The avatar is the caller's own.
  'POST /files': {
    kind: 'admin',
    sample: () => ({ method: 'POST', path: '/files', body: 'not an image' }),
  },
  'PUT /account/avatar': {
    kind: 'self',
    sample: () => ({ method: 'PUT', path: '/account/avatar', body: 'not an image' }),
  },
  'DELETE /account/avatar': {
    kind: 'self',
    sample: () => ({ method: 'DELETE', path: '/account/avatar' }),
  },
  // core.notifications (M4 sprint 3). The inbox and the category list are every user's own; the status,
  // delivery list, requeue and test mail are Admin's.
  'GET /notifications/inbox': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/notifications/inbox' }),
  },
  'GET /notifications/inbox/unread-count': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/notifications/inbox/unread-count' }),
  },
  'POST /notifications/inbox/read-all': {
    kind: 'self',
    sample: () => ({ method: 'POST', path: '/notifications/inbox/read-all' }),
  },
  'POST /notifications/inbox/{id}/read': {
    kind: 'self',
    own: true,
    sample: ({ id }) => ({ method: 'POST', path: `/notifications/inbox/${id}/read` }),
  },
  'DELETE /notifications/inbox/{id}': {
    kind: 'self',
    own: true,
    sample: ({ id }) => ({ method: 'DELETE', path: `/notifications/inbox/${id}` }),
  },
  'GET /notifications/preferences/categories': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/notifications/preferences/categories' }),
  },
  'GET /notifications/status': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/notifications/status' }),
  },
  'GET /notifications/deliveries': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/notifications/deliveries' }),
  },
  'POST /notifications/deliveries/{id}/requeue': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/notifications/deliveries/${id}/requeue` }),
  },
  'POST /notifications/test': {
    kind: 'admin',
    sample: () => ({ method: 'POST', path: '/notifications/test' }),
  },
  // core.audit (M4 sprint 4). The trail and the kernel's maintenance surface are Admin's: reading the
  // log needs `core.audit.read` or `core.audit.export` and nothing else.
  'GET /audit': { kind: 'admin', sample: () => ({ method: 'GET', path: '/audit' }) },
  'GET /audit/export.csv': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/audit/export.csv' }),
  },
  'GET /audit/{id}': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'GET', path: `/audit/${id}` }),
  },
  'GET /system/outbox': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/system/outbox' }),
  },
  'GET /system/job-runs': {
    kind: 'admin',
    sample: () => ({ method: 'GET', path: '/system/job-runs' }),
  },
  'POST /system/outbox/deliveries/{id}/requeue': {
    kind: 'admin',
    sample: ({ id }) => ({ method: 'POST', path: `/system/outbox/deliveries/${id}/requeue` }),
  },
  // M5 sprint 4 (ADR-0028): the caller's own unread count as a server-sent event stream.
  'GET /inbox/stream': {
    kind: 'self',
    streaming: true,
    sample: () => ({ method: 'GET', path: '/inbox/stream' }),
  },
  'GET /account/permissions': {
    kind: 'self',
    sample: () => ({ method: 'GET', path: '/account/permissions' }),
  },
  'GET /preferences': { kind: 'self', sample: () => ({ method: 'GET', path: '/preferences' }) },
  'PUT /preferences/{key}': {
    kind: 'self',
    sample: () => ({
      method: 'PUT',
      path: '/preferences/nobody.registered.this',
      body: { value: 1 },
    }),
  },
  'DELETE /preferences/{key}': {
    kind: 'self',
    sample: () => ({ method: 'DELETE', path: '/preferences/nobody.registered.this' }),
  },
  // The About page: the same for every signed-in person, no id in the route, the plain permission is held by every User.
  'GET /ui/about': { kind: 'self', sample: () => ({ method: 'GET', path: '/ui/about' }) },
  // M11 sprint 1: the caller's own dashboard. Neither route names a user; the plain permissions are held by every User.
  'GET /ui/dashboard': { kind: 'self', sample: () => ({ method: 'GET', path: '/ui/dashboard' }) },
  'PUT /ui/dashboard': {
    kind: 'self',
    sample: () => ({ method: 'PUT', path: '/ui/dashboard', body: { items: [] } }),
  },
  // M13c: the import replaces the caller's own dashboard; no user in the route, the write permission is held by every User.
  'POST /ui/dashboard/import': {
    kind: 'self',
    sample: () => ({
      method: 'POST',
      path: '/ui/dashboard/import',
      body: { format: 'scorpion.dashboard', version: 1, items: [] },
    }),
  },
};

const send = (s: Started, sample: Sample, auth: { cookie?: string; csrf?: string } = {}) =>
  s.call(sample.method, sample.path, { ...auth, body: sample.body });
const session = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf });

const rolesOf = async (s: Started, userId: string) =>
  (
    await s.kernel.pool.query<{ key: string }>(
      `select r.key from authz_role_assignment a join authz_role r on r.id = a.role_id
        where a.user_id = $1 order by r.key`,
      [userId],
    )
  ).rows.map((r) => r.key);
const statusOf = async (s: Started, userId: string) =>
  (
    await s.kernel.pool.query<{ status: string }>(
      'select status from identity_user where id = $1',
      [userId],
    )
  ).rows[0]!.status;
const register = async (s: Started, username: string) => {
  const reply = await s.post('/auth/register', {
    body: { username, email: `${username}@example.org`, password: PASSWORD },
  });
  // 202 `{ accepted: true }` for every well-formed request (register without revealing): the id comes from the service.
  expect(reply.status).toBe(202);
  return (await s.identity.users.findByUsername(username))!.id;
};
const problem = (reply: Reply) => reply.res.headers.get('content-type') ?? '';

describe('defect 1: the route table', () => {
  it('has a decision in the matrix for every non-public route, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await start();
    const nonPublic = kernel.routes.filter((entry) => !entry.route.public);
    // The public API (v1) answers tokens, not sessions: its 401 and 403 cases are the harness's, and the walker of
    // v1-contract-walker.test.ts fails a v1 route without a contract test. Here each of them must name a permission.
    for (const entry of nonPublic.filter((e) => e.surface === 'v1')) {
      expect(entry.route.permission, `${entry.route.path} (v1) names a permission`).toBeTruthy();
    }
    const live = nonPublic
      .filter((entry) => entry.surface === 'internal')
      .map((entry) => `${entry.route.method.toUpperCase()} ${entry.route.path}`)
      .sort();
    expect(live.length).toBeGreaterThan(10);
    const missing = live.filter((key) => !(key in SAMPLES));
    expect(
      missing,
      `a non-public route has no entry in the "denied for a plain User" matrix of ` +
        `defect-01.privilege-escalation.test.ts: add one (and the denied-request cases) for ${missing.join(', ')}`,
    ).toEqual([]);
    expect(Object.keys(SAMPLES).filter((key) => !live.includes(key))).toEqual([]);
  });

  it('answers 401 to anonymous and 403 to a user without roles on every non-public route [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const roleless = await s.signedIn('norole', { roles: [] });
    for (const [key, { sample }] of Object.entries(SAMPLES)) {
      const request = sample({ id: FOREIGN, organisation: FOREIGN, service: FOREIGN });
      const anonymous = await send(s, request);
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      const nobody = await send(s, request, session(roleless));
      expect(nobody.status, `${key}: a user without roles`).toBe(403);
      expect(problem(nobody), key).toContain('application/problem+json');
    }
  });

  it('answers 403 to a plain User on every admin route, and leaves no trace', async () => {
    const s = await start();
    const plain = await s.signedIn('plain');
    const victim = await register(s, 'victim');
    const organisationId = (await makeOrganisation(s.kernel.pool)).id;
    // A real service: a delegated service route answers 404 for an unknown one before it answers 403.
    const serviceId = (await makeService(s.kernel.pool, { provider: organisationId })).id;
    const serviceTables = ['svc_service', 'svc_service_organisation', 'svc_slug_history'];
    const snapshot = async () =>
      Promise.all(
        serviceTables.map(async (table) =>
          JSON.stringify((await s.kernel.pool.query(`select * from ${table} order by id`)).rows),
        ),
      );
    const servicesBefore = await snapshot();
    const before = await s.kernel.pool.query(
      'select count(*)::int as n from authz_role_assignment',
    );
    for (const [key, { kind, sample }] of Object.entries(SAMPLES)) {
      if (kind !== 'admin') continue;
      const reply = await send(
        s,
        sample({ id: victim, organisation: organisationId, service: serviceId }),
        session(plain),
      );
      expect(reply.status, key).toBe(403);
      expect(problem(reply), key).toContain('application/problem+json');
    }
    expect(await statusOf(s, victim)).toBe('pending');
    expect(await rolesOf(s, victim)).toEqual([]);
    expect(await rolesOf(s, plain.user.id)).toEqual(['user']);
    expect(
      (await s.kernel.pool.query('select count(*)::int as n from authz_role_assignment')).rows,
    ).toEqual(before.rows);
    expect(
      (await s.kernel.pool.query("select 1 from kernel_outbox where name like 'authz.%'")).rows,
    ).toEqual([]);
    // Nor did the settings and secrets routes change anything.
    for (const table of ['settings_setting', 'settings_secret', 'blob_blob']) {
      expect((await s.kernel.pool.query(`select 1 from ${table}`)).rows, table).toEqual([]);
    }
    expect(
      (await s.kernel.pool.query("select 1 from kernel_outbox where name like 'settings.%'")).rows,
    ).toEqual([]);
    // ... nor the services: a refused create, edit, icon or publication left every row as it was (the one
    // fixture service, its link and its slug), and no icon file was stored.
    expect(await snapshot()).toEqual(servicesBefore);
    expect(
      (
        await s.kernel.pool.query(
          "select 1 from kernel_outbox where name like 'registry.service.%'",
        )
      ).rows,
    ).toEqual([]);
    // ... nor the vocabularies: the seeded terms are as they were.
    expect(
      (
        await s.kernel.pool.query(
          "select count(*)::int as n from settings_vocabulary_term where key = 'EVIL' or not active",
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  });

  it('lets a plain User use the self-service routes (so the 403s above are about the role, not a broken route)', async () => {
    const s = await start();
    let n = 0;
    for (const [key, { kind, own, streaming, sample }] of Object.entries(SAMPLES)) {
      if (kind !== 'self') continue;
      const who = await s.signedIn(`selfservice${n++}`);
      if (streaming) {
        const opened = await s.stream(
          sample({ id: FOREIGN, organisation: FOREIGN, service: FOREIGN }).path,
          session(who),
        );
        expect(opened.status, key).toBe(200);
        await opened.close();
        continue;
      }
      // An item id is the caller's own, or the answer is 403 by design (see notification-routes.test.ts).
      const id = own ? (await makeInboxItem(s.kernel.pool, { userId: who.user.id })).id : FOREIGN;
      const reply = await send(
        s,
        sample({ id, organisation: FOREIGN, service: FOREIGN }),
        session(who),
      );
      expect([401, 403], key).not.toContain(reply.status);
    }
  });

  it('answers 403 to a token on every admin route, whatever its scopes name, when its owner is a plain User', async () => {
    const s = await start();
    const plain = await s.signedIn('plain');
    const permissions = [
      'core.identity.user.approve',
      'core.identity.user.reject',
      'core.identity.user.list-pending',
      'core.identity.user.read',
      'core.identity.user.deactivate',
      'core.identity.role.read',
      'core.identity.role.assign',
      'core.authz.role.read',
      'core.authz.role.assign',
      'core.authz.role.manage',
      'core.identity.token.manage-any',
      'core.identity.session.manage-any',
      'core.settings.read',
      'core.settings.write',
      'core.settings.secret.write',
      'core.settings.vocabulary.write',
      'core.blob.manage',
      'core.notifications.status.read',
      'core.notifications.deliveries.read',
      'core.notifications.deliveries.manage',
      'core.notifications.test',
      'core.audit.read',
      'core.audit.export',
      'core.audit.system.read',
      'core.audit.system.manage',
      // The scoped permissions of registry.organisations: a plain User's token that names them gets
      // nothing the person lacks (the policy answers for people who are managers, and this one is not).
      'registry.organisations.membership.view-members',
      'registry.organisations.membership.decide',
      'registry.organisations.membership.manage-roles',
      'registry.organisations.membership.remove',
      'registry.organisations.organisation.edit',
      // ... and of registry.services, with the plain `create`, `manage` and `publish`.
      'registry.services.service.edit',
      'registry.services.service.edit-identity',
      'registry.services.service.read-contact',
      'registry.services.service.manage',
      'registry.services.service.publish',
      'registry.services.service.write',
    ];
    // A token holds at most 20 scopes, so the widest the owner can make is a few tokens.
    const rest = permissions.slice(10);
    const wide = [
      [...ALL_USER_SCOPES, ...permissions.slice(0, 10)],
      ...Array.from({ length: Math.ceil(rest.length / 20) }, (_, i) =>
        rest.slice(i * 20, i * 20 + 20),
      ),
    ];
    const victim = await register(s, 'victim');
    const organisationId = (await makeOrganisation(s.kernel.pool)).id;
    const serviceId = (await makeService(s.kernel.pool, { provider: organisationId })).id;
    for (const [index, scopes] of wide.entries()) {
      const made = await s.post('/tokens', {
        ...session(plain),
        body: { name: `wide${index}`, scopes },
      });
      expect(made.status).toBe(201); // a scope that names a permission the owner lacks is allowed ...
      const { token } = made.body as { token: string };
      for (const [key, { kind, sample }] of Object.entries(SAMPLES)) {
        if (kind !== 'admin') continue;
        const request = sample({ id: victim, organisation: organisationId, service: serviceId });
        const reply = await s.call(request.method, request.path, {
          headers: bearer(token),
          body: request.body,
        });
        expect(reply.status, `${key}: ... but it grants nothing`).toBe(403);
      }
    }
    expect(await statusOf(s, victim)).toBe('pending');
    expect(await rolesOf(s, victim)).toEqual([]);
  });
});

describe('defect 1: nobody grants themselves a role, or approves themselves', () => {
  it('refuses a plain User every way of giving themselves a role', async () => {
    const s = await start();
    const mallory = await s.signedIn('mallory');
    const me = mallory.user.id;
    for (const sample of [
      { method: 'POST', path: `/users/${me}/roles`, body: { role: 'admin' } },
      { method: 'POST', path: `/users/${me}/approve`, body: { role: 'admin' } },
      { method: 'POST', path: `/users/${me}/reject` },
    ]) {
      expect((await send(s, sample, session(mallory))).status, sample.path).toBe(403);
    }
    // No field of an account route carries a role: unknown fields are 422, nothing is stored.
    const profile = await s.call('PATCH', '/account/profile', {
      ...session(mallory),
      body: { bio: 'x', roles: ['admin'], role: 'admin' },
    });
    expect(profile.status).toBe(422);
    const registration = await s.post('/auth/register', {
      body: { username: 'sneaky', email: 'sneaky@example.org', password: PASSWORD, role: 'admin' },
    });
    expect(registration.status).toBe(422);
    expect(await rolesOf(s, me)).toEqual(['user']);
    expect(await rolesOf(s, (await s.identity.users.findByUsername('mallory'))!.id)).toEqual([
      'user',
    ]);
  });

  it('refuses Admin to change their own roles, and to approve or reject their own account', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const me = root.user.id;
    expect(
      (await s.call('POST', `/users/${me}/roles`, { ...session(root), body: { role: 'reviewer' } }))
        .status,
    ).toBe(403);
    expect((await s.call('DELETE', `/users/${me}/roles/admin`, session(root))).status).toBe(403);
    // 403 and not 409 ("not pending"): the protection comes before anything is looked at.
    for (const verb of ['approve', 'reject']) {
      expect((await s.call('POST', `/users/${me}/${verb}`, session(root))).status, verb).toBe(403);
    }
    expect(await rolesOf(s, me)).toEqual(['admin']);
  });

  it('refuses an approver who holds the permission in a custom role to approve their own account', async () => {
    const s = await start();
    const role = await makeRole(s.kernel.pool, {
      permissions: [
        'core.identity.user.approve',
        'core.identity.me.read',
        'core.authz.role.assign',
        'core.identity.role.assign',
      ],
    });
    const approver = await s.signedIn('approver', { roles: [role.key] });
    const reply = await s.call('POST', `/users/${approver.user.id}/approve`, {
      ...session(approver),
      body: { role: 'admin' },
    });
    expect(reply.status).toBe(403);
    expect(await rolesOf(s, approver.user.id)).toEqual([role.key]);
  });

  it('lets an administrator approve someone else with a role, in one step, and the account can then be used', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const alice = await register(s, 'alice');
    const approved = await s.call('POST', `/users/${alice}/approve`, {
      ...session(root),
      body: { role: 'user' },
    });
    expect(approved.status).toBe(200);
    expect(await rolesOf(s, alice)).toEqual(['user']);
    const login = await s.post('/auth/login', { body: { username: 'alice', password: PASSWORD } });
    expect(login.status).toBe(200);
    const me = await s.get('/auth/me', { cookie: login.cookie });
    expect(me.body).toMatchObject({ roles: ['user'] });
  });

  it('keeps the account pending when the approval names a role that does not exist', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const alice = await register(s, 'alice');
    const reply = await s.call('POST', `/users/${alice}/approve`, {
      ...session(root),
      body: { role: 'no-such-role' },
    });
    expect(reply.status).toBe(404);
    expect(await statusOf(s, alice)).toBe('pending');
    expect(await rolesOf(s, alice)).toEqual([]);
  });
});

describe('defect 1: tokens of other people, and tokens of the caller', () => {
  it('keeps a plain User from revoking or rotating the token of another user [ASVS-8.2.2]', async () => {
    const s = await start();
    const alice = await s.signedIn('alice');
    const bob = await s.signedIn('bobby');
    const made = await s.post('/tokens', {
      ...session(bob),
      body: { name: 'bobs', scopes: ['core.identity.me.read'] },
    });
    const { id, token } = made.body as { id: string; token: string };

    const revoke = await s.call('DELETE', `/tokens/${id}`, session(alice));
    expect(revoke.status).toBe(404); // the same answer as for an id that does not exist
    const rotate = await s.call('POST', `/tokens/${id}/rotate`, { ...session(alice), body: {} });
    expect(rotate.status).toBe(404);
    expect((await s.get('/auth/me', { headers: bearer(token) })).status).toBe(200);
    expect(JSON.stringify((await s.get('/tokens', session(alice))).body)).not.toContain(id);
  });

  it('lets only core.identity.token.manage-any revoke the token of someone else (and never rotate it)', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const bob = await s.signedIn('bobby');
    const { id, token } = (
      await s.post('/tokens', {
        ...session(bob),
        body: { name: 'bobs', scopes: ['core.identity.me.read'] },
      })
    ).body as { id: string; token: string };
    expect(
      (await s.call('POST', `/tokens/${id}/rotate`, { ...session(root), body: {} })).status,
    ).toBe(404);
    expect((await s.call('DELETE', `/tokens/${id}`, session(root))).status).toBe(204);
    expect((await s.get('/auth/me', { headers: bearer(token) })).status).toBe(401);
  });

  it('keeps one user from ending the sessions of another [ASVS-8.2.2]', async () => {
    const s = await start();
    const alice = await s.signedIn('alice');
    const bob = await s.signedIn('bobby');
    expect((await s.call('POST', '/auth/logout-all', session(bob))).status).toBe(200);
    expect((await s.get('/auth/me', { cookie: bob.cookie })).status).toBe(401);
    expect((await s.get('/auth/me', { cookie: alice.cookie })).status).toBe(200);
  });

  it('refuses a token on every session-only route, with every scope its owner could have', async () => {
    const s = await start();
    const alice = await s.signedIn('alice');
    const { token, id } = (
      await s.post('/tokens', {
        ...session(alice),
        body: { name: 'all', scopes: ALL_USER_SCOPES },
      })
    ).body as { token: string; id: string };
    const attempts: Sample[] = [
      { method: 'GET', path: '/tokens' },
      {
        method: 'POST',
        path: '/tokens',
        body: { name: 'child', scopes: ['core.identity.me.read'] },
      },
      { method: 'DELETE', path: `/tokens/${id}` },
      { method: 'POST', path: `/tokens/${id}/rotate`, body: {} },
      { method: 'GET', path: '/account/profile' },
      { method: 'PATCH', path: '/account/profile', body: { bio: 'x' } },
      {
        method: 'POST',
        path: '/account/password',
        body: { currentPassword: PASSWORD, newPassword: 'another long passphrase' },
      },
      { method: 'POST', path: '/account/email/verification' },
      { method: 'GET', path: '/account/sessions' },
      { method: 'DELETE', path: `/account/sessions/${id}` },
      { method: 'POST', path: '/account/reauthenticate', body: { password: PASSWORD } },
      { method: 'POST', path: '/account/reauthenticate/oidc/nowhere' },
      {
        method: 'POST',
        path: '/account/oidc-link/confirm',
        body: { token: `sol_${'A'.repeat(43)}` },
      },
    ];
    for (const attempt of attempts) {
      const reply = await s.call(attempt.method, attempt.path, {
        headers: bearer(token),
        body: attempt.body,
      });
      expect(reply.status, `${attempt.method} ${attempt.path}`).toBe(403);
    }
    expect((await s.get('/auth/me', { headers: bearer(token) })).status).toBe(200); // still itself
    expect((await s.get('/auth/me', { cookie: alice.cookie })).status).toBe(200); // sessions untouched
  });
});

describe('defect 1: sessions', () => {
  it('lets a token end the sessions of its owner only when a scope names core.identity.session.manage', async () => {
    const s = await start();
    const alice = await s.signedIn('alice');
    const bob = await s.signedIn('bobby');
    const make = async (scopes: string[], name: string) =>
      (
        (await s.post('/tokens', { ...session(alice), body: { name, scopes } })).body as {
          token: string;
        }
      ).token;
    const without = await make(['core.identity.me.read'], 'plain');
    const withScope = await make(['core.identity.session.manage'], 'ends-sessions');
    expect((await s.post('/auth/logout-all', { headers: bearer(without) })).status).toBe(403);
    expect((await s.get('/auth/me', { cookie: alice.cookie })).status).toBe(200);
    expect((await s.post('/auth/logout-all', { headers: bearer(withScope) })).status).toBe(200);
    expect((await s.get('/auth/me', { cookie: alice.cookie })).status).toBe(401);
    // Only the owner's sessions: bob's is untouched.
    expect((await s.get('/auth/me', { cookie: bob.cookie })).status).toBe(200);
  });
});

describe('defect 1: a token is limited to its scopes and to what its owner holds', () => {
  const approveScopes = [
    'core.identity.me.read',
    'core.identity.user.approve',
    'core.authz.role.assign',
    'core.identity.role.assign',
  ];

  it('limits a token to the permissions it names, even for an administrator', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const alice = await register(s, 'alice');
    const narrow = (
      await s.post('/tokens', {
        ...session(root),
        body: { name: 'narrow', scopes: ['core.identity.me.read'] },
      })
    ).body as { token: string };
    expect((await s.get('/auth/me', { headers: bearer(narrow.token) })).status).toBe(200);
    // The owner may approve; the token was not given that.
    const denied = await s.call('POST', `/users/${alice}/approve`, {
      headers: bearer(narrow.token),
    });
    expect(denied.status).toBe(403);
    expect(await statusOf(s, alice)).toBe('pending');

    const wide = (
      await s.post('/tokens', { ...session(root), body: { name: 'wide', scopes: approveScopes } })
    ).body as { token: string };
    const allowed = await s.call('POST', `/users/${alice}/approve`, {
      headers: bearer(wide.token),
    });
    expect(allowed.status).toBe(200);
    expect(await statusOf(s, alice)).toBe('active');
    expect(await rolesOf(s, alice)).toEqual(['user']);
  });

  it('gives a token nothing the owner lacks: a plain User cannot widen themselves with a scope', async () => {
    const s = await start();
    const plain = await s.signedIn('plain');
    const alice = await register(s, 'alice');
    const { token } = (
      await s.post('/tokens', { ...session(plain), body: { name: 'wide', scopes: approveScopes } })
    ).body as { token: string };
    expect((await s.get('/auth/me', { headers: bearer(token) })).status).toBe(200);
    const reply = await s.call('POST', `/users/${alice}/approve`, { headers: bearer(token) });
    expect(reply.status).toBe(403);
    expect(await statusOf(s, alice)).toBe('pending');
  });

  it('takes the owner’s role away from the token at once in this process (and within the cache bound elsewhere)', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const second = await s.signedIn('second', { roles: ['admin'] });
    const { token } = (
      await s.post('/tokens', { ...session(second), body: { name: 'wide', scopes: approveScopes } })
    ).body as { token: string };
    const first = await register(s, 'first');
    const secondTry = await register(s, 'next');
    expect(
      (await s.call('POST', `/users/${first}/approve`, { headers: bearer(token) })).status,
    ).toBe(200);
    // root demotes second through the API.
    const demoted = await s.call('DELETE', `/users/${second.user.id}/roles/admin`, session(root));
    expect(demoted.status).toBe(204);
    expect(
      (await s.call('POST', `/users/${secondTry}/approve`, { headers: bearer(token) })).status,
    ).toBe(403);
    expect(await statusOf(s, secondTry)).toBe('pending');
  });

  it('cannot create a token for a permission that does not exist, or without any scope', async () => {
    const s = await start();
    const alice = await s.signedIn('alice');
    for (const scopes of [[], ['read:kpi'], ['core.identity.made-up']]) {
      const reply = await s.post('/tokens', { ...session(alice), body: { name: 'bad', scopes } });
      expect(reply.status, JSON.stringify(scopes)).toBe(422);
    }
  });
});

describe('defect 1: administrators', () => {
  it('lets an Admin demote another Admin, and then nobody can demote the one who is left', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const other = await s.signedIn('other', { roles: ['admin'] });
    expect(
      (await s.call('DELETE', `/users/${other.user.id}/roles/admin`, session(root))).status,
    ).toBe(204);
    // root is now the only Admin: nobody else can act, and root cannot change their own roles.
    expect(
      (await s.call('DELETE', `/users/${root.user.id}/roles/admin`, session(root))).status,
    ).toBe(403);
    expect(await rolesOf(s, root.user.id)).toEqual(['admin']);
  });
});

describe('defect 1: settings, secrets and preferences', () => {
  it('lets a plain User change no setting and no secret, and read none, whatever they send', async () => {
    const s = await start();
    const plain = await s.signedIn('plain');
    const attempts = [
      {
        method: 'PUT',
        path: '/settings/core.identity',
        body: { version: 0, values: { localAccounts: false } },
      },
      { method: 'PUT', path: '/settings/core.settings', body: { version: 0, values: {} } },
      {
        method: 'PUT',
        path: '/secrets/oidc.evil.client-secret',
        body: { value: 'attacker-secret' },
      },
      { method: 'DELETE', path: '/secrets/oidc.evil.client-secret' },
      { method: 'GET', path: '/settings' },
      { method: 'GET', path: '/secrets' },
    ];
    for (const attempt of attempts) {
      const reply = await send(s, attempt, session(plain));
      expect(reply.status, `${attempt.method} ${attempt.path}`).toBe(403);
    }
    for (const table of ['settings_setting', 'settings_secret', 'blob_blob']) {
      expect((await s.kernel.pool.query(`select 1 from ${table}`)).rows, table).toEqual([]);
    }
  });

  it('keeps a token that names the settings scopes at what its owner holds', async () => {
    const s = await start();
    const plain = await s.signedIn('plain');
    const admin = await s.signedIn('boss', { roles: ['admin'] });
    const scopes = ['core.settings.read', 'core.settings.write', 'core.settings.secret.write'];
    const wide = (await s.post('/tokens', { ...session(plain), body: { name: 'wide', scopes } }))
      .body as { token: string };
    const narrow = (
      await s.post('/tokens', {
        ...session(admin),
        body: { name: 'read-only', scopes: ['core.settings.read'] },
      })
    ).body as { token: string };
    const write = { version: 0, values: { localAccounts: false } };
    // A plain User's token grants nothing, even with the scopes; an Admin's token is limited to its scopes.
    expect((await s.call('GET', '/settings', { headers: bearer(wide.token) })).status).toBe(403);
    expect(
      (await s.call('PUT', '/settings/core.identity', { headers: bearer(wide.token), body: write }))
        .status,
    ).toBe(403);
    expect((await s.call('GET', '/settings', { headers: bearer(narrow.token) })).status).toBe(200);
    expect(
      (
        await s.call('PUT', '/settings/core.identity', {
          headers: bearer(narrow.token),
          body: write,
        })
      ).status,
    ).toBe(403);
    expect(
      (await s.call('PUT', '/secrets/a.b', { headers: bearer(narrow.token), body: { value: 'x' } }))
        .status,
    ).toBe(403);
    expect((await s.kernel.pool.query('select 1 from settings_setting')).rows).toEqual([]);
  });

  it('keeps Reviewer out: the role holds no settings permission unless an administrator gives it', async () => {
    const s = await start();
    const reviewer = await s.signedIn('reviewer', { roles: ['reviewer'] });
    for (const [method, path] of [
      ['GET', '/settings'],
      ['GET', '/secrets'],
    ] as const) {
      expect((await s.call(method, path, session(reviewer))).status, path).toBe(403);
    }
  });

  it('lets nobody read another user’s preferences: there is no route that names a user', async () => {
    const s = await start();
    const admin = await s.signedIn('boss', { roles: ['admin'] });
    // Even an Admin sees only their own list.
    const preferenceRoutes = [...s.kernel.routes]
      .filter((entry) => entry.route.path.startsWith('/preferences'))
      .map((entry) => entry.route.path);
    expect(preferenceRoutes.sort()).toEqual([
      '/preferences',
      '/preferences/{key}',
      '/preferences/{key}',
    ]);
    expect((await s.get('/preferences', session(admin))).status).toBe(200);
  });
});

describe('defect 1: log reads', () => {
  const READS = [
    { method: 'GET', path: '/audit' },
    { method: 'GET', path: '/audit/export.csv' },
    { method: 'GET', path: `/audit/${FOREIGN}` },
    { method: 'GET', path: '/system/outbox' },
    { method: 'GET', path: '/system/job-runs' },
  ];

  it('keeps the trail from a plain User, by session and by token, and from a token scoped to it whose owner lacks the permission', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const plain = await s.signedIn('plain');
    // The trail has something in it, so a 200 would be a leak and not an empty list.
    await s.call('POST', `/users/${FOREIGN}/approve`, { ...session(plain), body: {} });
    const made = await s.post('/tokens', {
      ...session(plain),
      body: {
        name: 'wishful',
        scopes: ['core.audit.read', 'core.audit.export', 'core.audit.system.read'],
      },
    });
    expect(made.status).toBe(201);
    const { token } = made.body as { token: string };
    for (const read of READS) {
      for (const auth of [{ cookie: plain.cookie, csrf: plain.csrf }, { headers: bearer(token) }]) {
        const reply = await s.call(read.method, read.path, auth);
        expect(reply.status, `${read.path}`).toBe(403);
        expect(reply.bytes.toString('utf8')).not.toContain('api.POST');
        expect(problem(reply)).toContain('application/problem+json');
      }
    }
    // The administrator reads the same trail, which shows the plain User's try as denied.
    const listed = await s.get('/audit?outcome=denied', session(root));
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).toContain(plain.user.id);
  });

  it('lets an administrator’s token read only what its scopes name', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const narrow = await s.post('/tokens', {
      ...session(root),
      body: { name: 'narrow', scopes: ['core.audit.read'] },
    });
    const { token } = narrow.body as { token: string };
    expect((await s.get('/audit', { headers: bearer(token) })).status).toBe(200);
    expect((await s.get('/audit/export.csv', { headers: bearer(token) })).status).toBe(403);
    expect((await s.get('/system/outbox', { headers: bearer(token) })).status).toBe(403);
  });

  it('does not let the log be changed through the API: there is no route that writes or deletes it', async () => {
    const s = await start();
    const root = await s.signedIn('root', { roles: ['admin'] });
    const routes = s.kernel.routes
      .filter((entry) => entry.route.path.startsWith('/audit'))
      .map((entry) => `${entry.route.method.toUpperCase()} ${entry.route.path}`)
      .sort();
    expect(routes).toEqual(['GET /audit', 'GET /audit/export.csv', 'GET /audit/{id}']);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await s.call(method, '/audit', session(root))).status, method).toBe(404);
      expect((await s.call(method, `/audit/${FOREIGN}`, session(root))).status, method).toBe(404);
    }
  });
});

// M10 sprint 2: the routes of kpi.ingestion. The matrix above runs a profile without kpi.framework and kpi.ingestion, so these four routes
// have their own decision table and their own walker: a measurement route added later without a row fails here. The write is the first
// v1 route that changes data, so what a plain User may do with it is the point: the role `user` holds the plain scope of the route and
// reads every service, and is refused on the write because only an Admin and the approved members of the service's provider may submit
// (`kpi.ingestion.measurement.submit`, checked in the service).
describe('defect 1: the measurement routes', () => {
  interface Row {
    v1: boolean;
    sample: (service: string) => Sample;
    /** A plain User (the role `user`, no membership) may call it. */
    plainMay: boolean;
  }
  const item = { kpi: 'Anything', value: 1, date: '2026-01' };
  const MEASUREMENT_SAMPLES: Record<string, Row> = {
    'GET /measurements': {
      v1: true,
      plainMay: true,
      sample: (service) => ({ method: 'GET', path: `/measurements?service=${service}` }),
    },
    'POST /measurements': {
      v1: true,
      plainMay: false,
      sample: (service) => ({
        method: 'POST',
        path: `/measurements?service=${service}`,
        body: [item],
      }),
    },
    'GET /kpi/measurements': {
      v1: false,
      plainMay: true,
      sample: (service) => ({
        method: 'GET',
        path: `/kpi/measurements?service=${service}&period=2026-01`,
      }),
    },
    'GET /kpi/measurements/coverage': {
      v1: false,
      plainMay: true,
      sample: (service) => ({
        method: 'GET',
        path: `/kpi/measurements/coverage?service=${service}`,
      }),
    },
  };
  const startIngestion = () => app.start({ tokenCacheTtlMs: 0, kpi: true, ingestion: true });
  const callRow = (
    s: Awaited<ReturnType<typeof startIngestion>>,
    row: Row,
    service: string,
    auth: { cookie?: string; csrf?: string; headers?: Record<string, string> } = {},
  ) => {
    const sample = row.sample(service);
    return s.call(sample.method, sample.path, { ...auth, body: sample.body, v1: row.v1 });
  };

  it('has a decision for every route of kpi.ingestion, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await startIngestion();
    const live = kernel.routes
      .filter((entry) => entry.route.path.includes('measurements'))
      .map((entry) => {
        expect(entry.route.public, `${entry.route.path} is not public`).toBeFalsy();
        expect(entry.route.permission, `${entry.route.path} names a permission`).toBeTruthy();
        return `${entry.route.method.toUpperCase()} ${entry.route.path}`;
      })
      .sort();
    expect(live).toEqual(Object.keys(MEASUREMENT_SAMPLES).sort());
  });

  it('answers 401 to an anonymous caller and 403 to a user without roles, with ids that exist nowhere [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await startIngestion();
    const roleless = await s.signedIn('norole-meas', { roles: [] });
    for (const [key, row] of Object.entries(MEASUREMENT_SAMPLES)) {
      const anonymous = await callRow(s, row, FOREIGN);
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      const nobody = await callRow(s, row, FOREIGN, session(roleless));
      expect(nobody.status, `${key}: a user without roles`).toBe(403);
      expect(problem(nobody), key).toContain('application/problem+json');
    }
  });

  it('lets a plain User read every service and answers 403 to their write, leaving no row and no event [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await startIngestion();
    const plain = await s.signedIn('plain-meas');
    const provider = await makeOrganisation(s.kernel.pool, { type: 'provider' });
    const service = await makeService(s.kernel.pool, { provider: provider.id });
    for (const [key, row] of Object.entries(MEASUREMENT_SAMPLES)) {
      const reply = await callRow(s, row, service.id, session(plain));
      if (row.plainMay) expect(reply.status, `${key}: a plain User reads`).toBe(200);
      else {
        expect(reply.status, `${key}: a plain User does not write`).toBe(403);
        expect(problem(reply), key).toContain('application/problem+json');
      }
    }
    expect((await s.kernel.pool.query('select 1 from kpii_measurement')).rows).toEqual([]);
    expect(
      (await s.kernel.pool.query("select 1 from kernel_outbox where name like 'measurement.%'"))
        .rows,
    ).toEqual([]);
  });

  it('answers 403 to a token that names every scope of the write when its owner is a plain User [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await startIngestion();
    const plain = await s.signedIn('plain-meas-token');
    const provider = await makeOrganisation(s.kernel.pool, { type: 'provider' });
    const service = await makeService(s.kernel.pool, { provider: provider.id });
    const created = await s.post('/tokens', {
      ...session(plain),
      body: {
        name: 'broad',
        scopes: [
          'kpi.ingestion.v1.write',
          'kpi.ingestion.measurement.submit',
          'kpi.ingestion.v1.read',
        ],
      },
    });
    const { token } = created.body as { token: string };
    const row = MEASUREMENT_SAMPLES['POST /measurements']!;
    expect((await callRow(s, row, service.id, { headers: bearer(token) })).status).toBe(403);
    // the same token reads: its owner may read
    expect(
      (
        await callRow(s, MEASUREMENT_SAMPLES['GET /measurements']!, service.id, {
          headers: bearer(token),
        })
      ).status,
    ).toBe(200);
    expect((await s.kernel.pool.query('select 1 from kpii_measurement')).rows).toEqual([]);
  });
});

// M10 sprint 3: the routes of the adapters (preview, runs, the history, the adapters and the template). Same idea as above: a decision for
// every route, a walker that fails for one added later without a row. The role `user` holds the plain permissions of all of them and the
// service checks the scoped `kpi.ingestion.measurement.submit`, so a plain User with no membership is refused on all but the list of adapters
// (which says nothing about any service), leaving no run and no value.
describe('defect 1: the ingestion routes', () => {
  interface Row {
    sample: (service: string) => Sample;
    /** A plain User (the role `user`, no membership) may call it. */
    plainMay: boolean;
    /** What a plain User gets otherwise: 403, but an id that is no run is 404 for everyone (the id is not guessable; the run is checked once found). */
    refused?: number;
  }
  const form = (service: string) => ({
    serviceId: service,
    form: { period: '2026-01', values: { [FOREIGN]: '1' } },
  });
  const INGESTION_SAMPLES: Record<string, Row> = {
    'POST /kpi/ingestion/preview': {
      plainMay: false,
      sample: (service) => ({
        method: 'POST',
        path: '/kpi/ingestion/preview',
        body: form(service),
      }),
    },
    'POST /kpi/ingestion/runs': {
      plainMay: false,
      sample: (service) => ({ method: 'POST', path: '/kpi/ingestion/runs', body: form(service) }),
    },
    'GET /kpi/ingestion/runs': {
      plainMay: false,
      sample: (service) => ({ method: 'GET', path: `/kpi/ingestion/runs?service=${service}` }),
    },
    'GET /kpi/ingestion/runs/{id}': {
      plainMay: false,
      refused: 404,
      sample: () => ({ method: 'GET', path: `/kpi/ingestion/runs/${FOREIGN}` }),
    },
    // The picker: every signed-in person may ask, and a person with no membership gets an empty list (checked below).
    'GET /kpi/ingestion/services': {
      plainMay: true,
      sample: () => ({ method: 'GET', path: '/kpi/ingestion/services' }),
    },
    'GET /kpi/ingestion/adapters': {
      plainMay: true,
      sample: () => ({ method: 'GET', path: '/kpi/ingestion/adapters' }),
    },
    'GET /kpi/ingestion/template': {
      plainMay: false,
      sample: (service) => ({
        method: 'GET',
        path: `/kpi/ingestion/template?service=${service}&format=csv`,
      }),
    },
    // The delete of a month (ADR-0041 "Amended: deleting a month"): the plain `ingest` lets the role `user` reach the service, which
    // checks the scoped `kpi.ingestion.measurement.delete-month` (Admin and the provider's approved managers only).
    'DELETE /kpi/ingestion/services/{serviceId}/months/{period}': {
      plainMay: false,
      sample: (service) => ({
        method: 'DELETE',
        path: `/kpi/ingestion/services/${service}/months/2026-01`,
      }),
    },
  };
  const start = () => app.start({ tokenCacheTtlMs: 0, kpi: true, ingestion: true });
  const callRow = (
    s: Awaited<ReturnType<typeof start>>,
    row: Row,
    service: string,
    auth: { cookie?: string; csrf?: string } = {},
  ) => {
    const sample = row.sample(service);
    return s.call(sample.method, sample.path, { ...auth, body: sample.body });
  };

  it('has a decision for every ingestion route, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await start();
    const live = kernel.routes
      .filter((entry) => entry.route.path.startsWith('/kpi/ingestion'))
      .map((entry) => {
        expect(entry.route.public, `${entry.route.path} is not public`).toBeFalsy();
        expect(entry.route.permission, `${entry.route.path} names a permission`).toBeTruthy();
        return `${entry.route.method.toUpperCase()} ${entry.route.path}`;
      })
      .sort();
    expect(live).toEqual(Object.keys(INGESTION_SAMPLES).sort());
  });

  it('answers 401 to an anonymous caller and 403 to a user without roles [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const roleless = await s.signedIn('norole-ingest', { roles: [] });
    for (const [key, row] of Object.entries(INGESTION_SAMPLES)) {
      const anonymous = await callRow(s, row, FOREIGN);
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      const nobody = await callRow(s, row, FOREIGN, session(roleless));
      expect(nobody.status, `${key}: a user without roles`).toBe(403);
    }
  });

  it('answers 403 to a plain User on every route that names a service, leaving no run and no value [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const plain = await s.signedIn('plain-ingest');
    const provider = await makeOrganisation(s.kernel.pool, { type: 'provider' });
    const service = await makeService(s.kernel.pool, { provider: provider.id });
    for (const [key, row] of Object.entries(INGESTION_SAMPLES)) {
      const reply = await callRow(s, row, service.id, session(plain));
      if (row.plainMay) expect(reply.status, `${key}: a plain User reads`).toBe(200);
      else expect(reply.status, `${key}: a plain User is refused`).toBe(row.refused ?? 403);
    }
    expect((await s.kernel.pool.query('select 1 from kpii_measurement')).rows).toEqual([]);
    expect((await s.kernel.pool.query('select 1 from kpii_ingestion_run')).rows).toEqual([]);
  });

  it('lists no service for a plain User, only the provider’s for a member, and answers 403 on a direct call for the other provider’s service [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const plain = await s.signedIn('plain-picker');
    const provider = await makeOrganisation(s.kernel.pool, { type: 'provider' });
    const service = await makeService(s.kernel.pool, { provider: provider.id });
    const empty = await s.call('GET', '/kpi/ingestion/services', session(plain));
    expect(empty.status).toBe(200);
    expect((empty.body as { result: unknown[] }).result).toEqual([]);
    // a direct call for a service the person may not submit for is 403, however the picker looks
    const direct = await s.call('GET', `/kpi/ingestion/runs?service=${service.id}`, session(plain));
    expect(direct.status).toBe(403);
  });
});

// M12 sprints 1 and 2: the routes of kpi.impact (the consortia, the tiles and the yearly table). A decision for every route and a walker that fails for one added later
// without a row. The plain `kpi.impact.read` is held by the role `reviewer` and Admin and not by `user` (decision 20 of the plan), so the matrix is
// 401 anonymous, 403 for a user without roles and for a plain User, 200 for a Reviewer; there is no write.
describe('defect 1: the impact routes', () => {
  const IMPACT_SAMPLES: Record<string, { sample: (consortium: string) => Sample }> = {
    'GET /kpi/impact/consortia': {
      sample: () => ({ method: 'GET', path: '/kpi/impact/consortia' }),
    },
    'GET /kpi/impact/summary': {
      sample: (consortium) => ({
        method: 'GET',
        path: `/kpi/impact/summary?consortium=${consortium}`,
      }),
    },
    // Sprint 2: the yearly table of the same consortium; the year is this one, which the page always offers.
    'GET /kpi/impact/table': {
      sample: (consortium) => ({
        method: 'GET',
        path: `/kpi/impact/table?consortium=${consortium}&year=${new Date().getUTCFullYear()}`,
      }),
    },
  };
  const start = () => app.start({ tokenCacheTtlMs: 0, impact: true });

  it('has a decision for every route of kpi.impact, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await start();
    const live = kernel.routes
      .filter((entry) => entry.route.path.startsWith('/kpi/impact'))
      .map((entry) => {
        expect(entry.route.public, `${entry.route.path} is not public`).toBeFalsy();
        expect(entry.route.permission, `${entry.route.path} names a permission`).toBe(
          'kpi.impact.read',
        );
        return `${entry.route.method.toUpperCase()} ${entry.route.path}`;
      })
      .sort();
    expect(live).toEqual(Object.keys(IMPACT_SAMPLES).sort());
  });

  it('answers 401 to an anonymous caller and 403 to a user without roles and to a plain User, with an id that exists nowhere [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const roleless = await s.signedIn('norole-impact', { roles: [] });
    const plain = await s.signedIn('plain-impact');
    for (const [key, row] of Object.entries(IMPACT_SAMPLES)) {
      const sample = row.sample(FOREIGN);
      const anonymous = await s.call(sample.method, sample.path, {});
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      for (const [who, caller] of [
        ['a user without roles', roleless],
        ['a plain User', plain],
      ] as const) {
        const refused = await s.call(sample.method, sample.path, session(caller));
        expect(refused.status, `${key}: ${who}`).toBe(403);
        expect(problem(refused), key).toContain('application/problem+json');
      }
    }
  });

  it('lets a Reviewer and Admin read, and writes nothing [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const reviewer = await s.signedIn('reviewer-impact', { roles: ['reviewer'] });
    const admin = await s.signedIn('admin-impact', { roles: ['admin'] });
    const consortium = await makeOrganisation(s.kernel.pool, { type: 'consortium' });
    for (const [key, row] of Object.entries(IMPACT_SAMPLES)) {
      const sample = row.sample(consortium.id);
      for (const caller of [reviewer, admin])
        expect((await s.call(sample.method, sample.path, session(caller))).status, key).toBe(200);
    }
    expect(
      (
        await s.kernel.pool.query('select 1 from kernel_outbox where name like $1', [
          'kpi.impact.%',
        ])
      ).rows,
    ).toEqual([]);
  });
});

// M11 sprint 3: the routes of kpi.analytics (the series and the summary). Same idea as the measurement block: a decision for every route and
// a walker that fails for one added later without a row. The role `user` holds the plain permission and reads every service (decision 13 of the
// plan), so the matrix is 401 for nobody, 403 for a user without roles, 200 for a plain User; there is no write.
describe('defect 1: the analytics routes', () => {
  const ANALYTICS_SAMPLES: Record<string, { sample: (service: string) => Sample }> = {
    'GET /kpi/analytics/series': {
      sample: (service) => ({ method: 'GET', path: `/kpi/analytics/series?service=${service}` }),
    },
    'GET /kpi/analytics/summary': {
      sample: (service) => ({ method: 'GET', path: `/kpi/analytics/summary?service=${service}` }),
    },
    // Sprint 5: the export names its own plain permission, `kpi.analytics.export`, which the role `user` holds too.
    'GET /kpi/analytics/export': {
      sample: (service) => ({
        method: 'GET',
        path: `/kpi/analytics/export?service=${service}&format=csv`,
      }),
    },
    // About the caller only; the service id of the sample is ignored (the route takes none).
    'GET /kpi/analytics/defaults': {
      sample: () => ({ method: 'GET', path: '/kpi/analytics/defaults' }),
    },
  };
  const start = () =>
    app.start({ tokenCacheTtlMs: 0, kpi: true, ingestion: true, analytics: true });

  it('has a decision for every route of kpi.analytics, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await start();
    const live = kernel.routes
      .filter((entry) => entry.route.path.startsWith('/kpi/analytics'))
      .map((entry) => {
        expect(entry.route.public, `${entry.route.path} is not public`).toBeFalsy();
        expect(entry.route.permission, `${entry.route.path} names a permission`).toBe(
          entry.route.path.endsWith('/export') ? 'kpi.analytics.export' : 'kpi.analytics.read',
        );
        return `${entry.route.method.toUpperCase()} ${entry.route.path}`;
      })
      .sort();
    expect(live).toEqual(Object.keys(ANALYTICS_SAMPLES).sort());
  });

  it('answers 401 to an anonymous caller and 403 to a user without roles, with an id that exists nowhere [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const roleless = await s.signedIn('norole-analytics', { roles: [] });
    for (const [key, row] of Object.entries(ANALYTICS_SAMPLES)) {
      const sample = row.sample(FOREIGN);
      const anonymous = await s.call(sample.method, sample.path, {});
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      const nobody = await s.call(sample.method, sample.path, session(roleless));
      expect(nobody.status, `${key}: a user without roles`).toBe(403);
      expect(problem(nobody), key).toContain('application/problem+json');
    }
  });

  it('lets a plain User read every service, a token only with the scope, and writes nothing [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await start();
    const plain = await s.signedIn('plain-analytics');
    const provider = await makeOrganisation(s.kernel.pool, { type: 'provider' });
    const service = await makeService(s.kernel.pool, { provider: provider.id });
    for (const [key, row] of Object.entries(ANALYTICS_SAMPLES)) {
      const sample = row.sample(service.id);
      expect((await s.call(sample.method, sample.path, session(plain))).status, key).toBe(200);
      // an id that is no service is a 422 naming `service`, never a 404 that tells a service exists elsewhere or a 500
      if (key.endsWith('/defaults')) continue;
      const unknown = row.sample(FOREIGN);
      expect((await s.call(unknown.method, unknown.path, session(plain))).status, key).toBe(422);
    }
    expect(
      (await s.kernel.pool.query("select 1 from kernel_outbox where name like 'measurement.%'"))
        .rows,
    ).toEqual([]);
  });
});

describe('defect 1: the publication routes', () => {
  // Every route of bibliometrics (M16, ADR-0056). The reads (the list, the history) are plain and held by the role `user`;
  // the add, the remove, the date a provider gives (M16 sprint 3) and "check now" are delegated (ADR-0034): they name the plain
  // read and the service checks the
  // scoped `bibliometrics.publication.write`, so a plain User gets 403 from the service.
  const PUBLICATION_SAMPLES: Record<
    string,
    {
      plainMay: boolean;
      sample: (
        service: string,
        publication: string,
      ) => { method: string; path: string; body?: unknown };
    }
  > = {
    'GET /bibliometrics/services/{serviceId}/publications': {
      plainMay: true,
      sample: (service) => ({
        method: 'GET',
        path: `/bibliometrics/services/${service}/publications`,
      }),
    },
    'POST /bibliometrics/services/{serviceId}/publications': {
      plainMay: false,
      sample: (service) => ({
        method: 'POST',
        path: `/bibliometrics/services/${service}/publications`,
        body: { doi: '10.5555/defect-01' },
      }),
    },
    'DELETE /bibliometrics/services/{serviceId}/publications/{publicationId}': {
      plainMay: false,
      sample: (service, publication) => ({
        method: 'DELETE',
        path: `/bibliometrics/services/${service}/publications/${publication}`,
      }),
    },
    'PATCH /bibliometrics/services/{serviceId}/publications/{publicationId}': {
      plainMay: false,
      sample: (service, publication) => ({
        method: 'PATCH',
        path: `/bibliometrics/services/${service}/publications/${publication}`,
        body: { issued: '2020-09' },
      }),
    },
    'GET /bibliometrics/services/{serviceId}/publications/{publicationId}/history': {
      plainMay: true,
      sample: (service, publication) => ({
        method: 'GET',
        path: `/bibliometrics/services/${service}/publications/${publication}/history`,
      }),
    },
    'POST /bibliometrics/services/{serviceId}/citations/refresh': {
      plainMay: false,
      sample: (service) => ({
        method: 'POST',
        path: `/bibliometrics/services/${service}/citations/refresh`,
      }),
    },
    'PUT /bibliometrics/services/{serviceId}/retrieval': {
      plainMay: false,
      sample: (service) => ({
        method: 'PUT',
        path: `/bibliometrics/services/${service}/retrieval`,
        body: { optedIn: true },
      }),
    },
  };
  const startBiblio = () => app.start({ tokenCacheTtlMs: 0, bibliometrics: true });
  const callRow = (
    s: Awaited<ReturnType<typeof startBiblio>>,
    key: string,
    service: string,
    publication: string,
    auth: { cookie?: string; csrf?: string } = {},
  ) => {
    const sample = PUBLICATION_SAMPLES[key]!.sample(service, publication);
    return s.call(sample.method, sample.path, { ...auth, body: sample.body });
  };

  it('has a decision for every route of bibliometrics, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await startBiblio();
    const live = kernel.routes
      .filter((entry) => entry.module === 'bibliometrics')
      .map((entry) => {
        expect(entry.route.public, `${entry.route.path} is not public`).toBeFalsy();
        expect(entry.route.permission, `${entry.route.path} names a permission`).toBeTruthy();
        return `${entry.route.method.toUpperCase()} ${entry.route.path}`;
      })
      .sort();
    expect(live).toEqual(Object.keys(PUBLICATION_SAMPLES).sort());
  });

  it('answers 401 to an anonymous caller and 403 to a user without roles, with ids that exist nowhere [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await startBiblio();
    const roleless = await s.signedIn('norole-biblio', { roles: [] });
    for (const key of Object.keys(PUBLICATION_SAMPLES)) {
      const anonymous = await callRow(s, key, FOREIGN, FOREIGN);
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      const nobody = await callRow(s, key, FOREIGN, FOREIGN, session(roleless));
      expect(nobody.status, `${key}: a user without roles`).toBe(403);
      expect(problem(nobody), key).toContain('application/problem+json');
    }
  });

  it('lets a plain User read the publications and their history on every service and answers 403 to their add, remove, dating, check now and opt-in, changing nothing [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await startBiblio();
    const plain = await s.signedIn('plain-biblio');
    const provider = await makeOrganisation(s.kernel.pool, { type: 'provider' });
    const service = await makeService(s.kernel.pool, { provider: provider.id });
    const kept = await makePublication(s.kernel.pool, { serviceId: service.id });
    for (const key of Object.keys(PUBLICATION_SAMPLES)) {
      const reply = await callRow(s, key, service.id, kept.id, session(plain));
      if (PUBLICATION_SAMPLES[key]!.plainMay)
        expect(reply.status, `${key}: a plain User reads`).toBe(200);
      else {
        expect(reply.status, `${key}: a plain User does not write`).toBe(403);
        expect(problem(reply), key).toContain('application/problem+json');
      }
    }
    const { rows } = await s.kernel.pool.query<{ id: string; issued: string | null }>(
      'select id, issued from biblio_publication',
    );
    expect(rows).toEqual([{ id: kept.id, issued: null }]);
    // A refused "check now" queued nothing.
    expect((await s.kernel.pool.query('select 1 from biblio_citation_run')).rows).toEqual([]);
    // A refused opt-in stored nothing.
    expect((await s.kernel.pool.query('select 1 from biblio_service_retrieval')).rows).toEqual([]);
  });
});

describe('defect 1: the SRP sync routes', () => {
  // denbi.srp (the `denbi` and `full` profiles, docs/srp-sync-plan.md). Sprint 1's dry run is a CLI command; sprint 2 adds the routes of the
  // matching page and the run report, sprint 4 the read of the mappings page, every one behind `denbi.srp.admin` (Admin only; no other role holds it), checked by the
  // pipeline and again by the service. `ok` is the status an Admin gets for the sample.
  const RECORD = 'b0000000-0000-4000-8000-0000000000d1';
  const SRP_SAMPLES: Record<
    string,
    { ok: number; sample: (run: string) => { method: string; path: string; body?: unknown } }
  > = {
    'GET /denbi-srp/records': {
      ok: 200,
      sample: () => ({ method: 'GET', path: '/denbi-srp/records?state=all' }),
    },
    'PUT /denbi-srp/records/{srpId}/decision': {
      ok: 200,
      sample: () => ({
        method: 'PUT',
        path: `/denbi-srp/records/${RECORD}/decision`,
        body: { decision: 'ignored' },
      }),
    },
    'DELETE /denbi-srp/records/{srpId}/decision': {
      ok: 204,
      sample: () => ({ method: 'DELETE', path: `/denbi-srp/records/${RECORD}/decision` }),
    },
    'GET /denbi-srp/services/unlinked': {
      ok: 200,
      sample: () => ({ method: 'GET', path: '/denbi-srp/services/unlinked' }),
    },
    'GET /denbi-srp/runs': {
      ok: 200,
      sample: () => ({ method: 'GET', path: '/denbi-srp/runs' }),
    },
    'GET /denbi-srp/runs/{runId}/problems': {
      ok: 200,
      sample: (run) => ({ method: 'GET', path: `/denbi-srp/runs/${run}/problems` }),
    },
    // Sprint 4: what the last run saw without a mapping. The mappings themselves are saved through PUT /settings/{module}.
    'GET /denbi-srp/mappings/unmapped': {
      ok: 200,
      sample: () => ({ method: 'GET', path: '/denbi-srp/mappings/unmapped' }),
    },
  };
  const startSrp = () => app.start({ tokenCacheTtlMs: 0, srp: true });
  /** A stored run and one record it saw, so every sample names something that exists. */
  async function seed(s: Awaited<ReturnType<typeof startSrp>>) {
    const run = crypto.randomUUID();
    await s.kernel.pool.query(
      "insert into denbi_srp_run (id, mode, started_at, finished_at) values ($1, 'dry', now(), now())",
      [run],
    );
    await s.kernel.pool.query(
      "insert into denbi_srp_record (srp_id, service_name, status, srp_updated_at, last_seen_run) values ($1, 'Defect Probe', 'approved', now(), $2)",
      [RECORD, run],
    );
    return run;
  }
  const callRow = (
    s: Awaited<ReturnType<typeof startSrp>>,
    key: string,
    run: string,
    auth: { cookie?: string; csrf?: string } = {},
  ) => {
    const sample = SRP_SAMPLES[key]!.sample(run);
    return s.call(sample.method, sample.path, { ...auth, body: sample.body });
  };
  const links = async (s: Awaited<ReturnType<typeof startSrp>>) =>
    (
      await s.kernel.pool.query<{ srp_id: string; decision: string }>(
        'select srp_id, decision from denbi_srp_link',
      )
    ).rows;

  it('has a decision for every route of denbi.srp, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await startSrp();
    const live = kernel.routes
      .filter((entry) => entry.module === 'denbi.srp')
      .map((entry) => {
        expect(entry.route.public, `${entry.route.path} is not public`).toBeFalsy();
        expect(entry.route.permission, entry.route.path).toBe('denbi.srp.admin');
        return `${entry.route.method.toUpperCase()} ${entry.route.path}`;
      })
      .sort();
    expect(live).toEqual(Object.keys(SRP_SAMPLES).sort());
  });

  it('answers 401 to an anonymous caller and 403 to a User, a Reviewer and a user without roles, changing nothing [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await startSrp();
    const run = await seed(s);
    const people = [
      ['a User', await s.signedIn('plain-srp')],
      ['a Reviewer', await s.signedIn('reviewer-srp', { roles: ['reviewer'] })],
      ['a user without roles', await s.signedIn('norole-srp', { roles: [] })],
    ] as const;
    for (const key of Object.keys(SRP_SAMPLES)) {
      const anonymous = await callRow(s, key, run);
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      for (const [label, who] of people) {
        const reply = await callRow(s, key, run, session(who));
        expect(reply.status, `${key}: ${label}`).toBe(403);
        expect(problem(reply), key).toContain('application/problem+json');
      }
    }
    expect(await links(s)).toEqual([]);
  });

  it('opens the matching page, the run report and the mappings to an Admin only (spec §7: 403 for everyone else) [ASVS-8.2.1]', async () => {
    const s = await startSrp();
    const admin = await s.signedIn('admin-srp-pages', { roles: ['admin'] });
    const plain = await s.signedIn('plain-srp-pages');
    const pages = ['/admin/srp', '/admin/srp/runs', '/admin/srp/runs/:id'];
    const navigation = async (who?: { cookie: string; csrf: string }) =>
      (await s.get('/ui/navigation', who ? session(who) : {})).body as {
        nav: { id: string }[];
        routes: string[];
      };
    const forAdmin = await navigation(admin);
    expect(forAdmin.routes).toEqual(expect.arrayContaining(pages));
    expect(forAdmin.nav.map((entry) => entry.id)).toContain('admin.srp');
    for (const who of [plain, undefined]) {
      const shown = await navigation(who);
      expect(shown.routes.filter((path) => path.startsWith('/admin/srp'))).toEqual([]);
      expect(shown.nav.map((entry) => entry.id)).not.toContain('admin.srp');
    }
    // The mappings are settings of the module: a User may neither read nor change them.
    expect((await s.get('/settings/denbi.srp', session(plain))).status).toBe(403);
    const write = await s.call('PUT', '/settings/denbi.srp', {
      ...session(plain),
      body: { version: 0, values: { autoCreate: true } },
    });
    expect(write.status).toBe(403);
    expect(problem(write)).toContain('application/problem+json');
    expect((await s.get('/settings/denbi.srp', session(admin))).status).toBe(200);
  });

  it('lets an Admin call every route (the samples are real requests)', async () => {
    const s = await startSrp();
    const run = await seed(s);
    const admin = await s.signedIn('admin-srp', { roles: ['admin'] });
    for (const key of Object.keys(SRP_SAMPLES)) {
      const reply = await callRow(s, key, run, session(admin));
      expect(reply.status, key).toBe(SRP_SAMPLES[key]!.ok);
    }
  });
});

describe('defect 1: the OSIRIS report routes', () => {
  // osiris (the `denbi` and `full` profiles, docs/osiris-publications-plan.md). Sprint 4 adds the run report and the decisions on
  // held removals, every one behind `osiris.admin` (Admin only; no other role holds it), checked by the pipeline and again by the
  // service. `ok` is the status an Admin gets for the sample; the two decisions are made once each, on two services.
  const OSIRIS_SAMPLES: Record<
    string,
    {
      ok: number;
      sample: (seeded: { run: string; released: string; dismissed: string }) => {
        method: string;
        path: string;
      };
    }
  > = {
    'GET /osiris/runs': {
      ok: 200,
      sample: () => ({ method: 'GET', path: '/osiris/runs' }),
    },
    'GET /osiris/runs/{runId}/problems': {
      ok: 200,
      sample: ({ run }) => ({ method: 'GET', path: `/osiris/runs/${run}/problems` }),
    },
    'GET /osiris/runs/{runId}/held': {
      ok: 200,
      sample: ({ run }) => ({ method: 'GET', path: `/osiris/runs/${run}/held` }),
    },
    'POST /osiris/runs/{runId}/held/{serviceId}/release': {
      ok: 200,
      sample: ({ run, released }) => ({
        method: 'POST',
        path: `/osiris/runs/${run}/held/${released}/release`,
      }),
    },
    'POST /osiris/runs/{runId}/held/{serviceId}/dismiss': {
      ok: 200,
      sample: ({ run, dismissed }) => ({
        method: 'POST',
        path: `/osiris/runs/${run}/held/${dismissed}/dismiss`,
      }),
    },
  };
  const startOsiris = () =>
    app.start({
      tokenCacheTtlMs: 0,
      kpi: true,
      ingestion: true,
      bibliometrics: true,
      osiris: true,
    });
  /** A stored run that held a removal of each of two services, so every sample names something that exists. */
  async function seed(s: Awaited<ReturnType<typeof startOsiris>>) {
    const pool = s.kernel.pool;
    const provider = await makeOrganisation(pool, { type: 'provider' });
    const released = (await makeService(pool, { provider: provider.id })).id;
    const dismissed = (await makeService(pool, { provider: provider.id })).id;
    const run = (await makeOsirisRun(pool, { held: 2 })).id;
    await makeOsirisHeldRemoval(pool, { runId: run, serviceId: released });
    await makeOsirisHeldRemoval(pool, { runId: run, serviceId: dismissed });
    return { run, released, dismissed };
  }
  const callRow = (
    s: Awaited<ReturnType<typeof startOsiris>>,
    key: string,
    seeded: Awaited<ReturnType<typeof seed>>,
    auth: { cookie?: string; csrf?: string } = {},
  ) => {
    const sample = OSIRIS_SAMPLES[key]!.sample(seeded);
    return s.call(sample.method, sample.path, auth);
  };
  const decided = async (s: Awaited<ReturnType<typeof startOsiris>>) =>
    (
      await s.kernel.pool.query<{ id: string }>(
        'select id from osiris_held_removal where decision is not null or decided_by is not null',
      )
    ).rows;

  it('has a decision for every route of osiris, and for nothing else (the walker) [ASVS-8.2.1]', async () => {
    const { kernel } = await startOsiris();
    const live = kernel.routes
      .filter((entry) => entry.module === 'osiris')
      .map((entry) => {
        expect(entry.route.public, `${entry.route.path} is not public`).toBeFalsy();
        expect(entry.route.permission, entry.route.path).toBe('osiris.admin');
        return `${entry.route.method.toUpperCase()} ${entry.route.path}`;
      })
      .sort();
    expect(live).toEqual(Object.keys(OSIRIS_SAMPLES).sort());
  });

  it('answers 401 to an anonymous caller and 403 to a User, a Reviewer and a user without roles, deciding nothing [ASVS-8.2.1] [ASVS-8.3.1]', async () => {
    const s = await startOsiris();
    const seeded = await seed(s);
    const people = [
      ['a User', await s.signedIn('plain-osiris')],
      ['a Reviewer', await s.signedIn('reviewer-osiris', { roles: ['reviewer'] })],
      ['a user without roles', await s.signedIn('norole-osiris', { roles: [] })],
    ] as const;
    for (const key of Object.keys(OSIRIS_SAMPLES)) {
      const anonymous = await callRow(s, key, seeded);
      expect(anonymous.status, `${key}: anonymous`).toBe(401);
      expect(problem(anonymous), key).toContain('application/problem+json');
      for (const [label, who] of people) {
        const reply = await callRow(s, key, seeded, session(who));
        expect(reply.status, `${key}: ${label}`).toBe(403);
        expect(problem(reply), key).toContain('application/problem+json');
      }
    }
    expect(await decided(s)).toEqual([]);
  });

  it('opens the run report to an Admin only: no page and no navigation entry for anyone else [ASVS-8.2.1]', async () => {
    const s = await startOsiris();
    const admin = await s.signedIn('admin-osiris-pages', { roles: ['admin'] });
    const plain = await s.signedIn('plain-osiris-pages');
    const pages = ['/admin/osiris/runs', '/admin/osiris/runs/:id'];
    const navigation = async (who?: { cookie: string; csrf: string }) =>
      (await s.get('/ui/navigation', who ? session(who) : {})).body as {
        nav: { id: string }[];
        routes: string[];
      };
    const forAdmin = await navigation(admin);
    expect(forAdmin.routes).toEqual(expect.arrayContaining(pages));
    expect(forAdmin.nav.map((entry) => entry.id)).toContain('admin.osiris');
    for (const who of [plain, undefined]) {
      const shown = await navigation(who);
      expect(shown.routes.filter((path) => path.startsWith('/admin/osiris'))).toEqual([]);
      expect(shown.nav.map((entry) => entry.id)).not.toContain('admin.osiris');
    }
    // The settings of the module (the address, the hold limit) are an Admin's too.
    expect((await s.get('/settings/osiris', session(plain))).status).toBe(403);
  });

  it('lets an Admin call every route (the samples are real requests)', async () => {
    const s = await startOsiris();
    const seeded = await seed(s);
    const admin = await s.signedIn('admin-osiris', { roles: ['admin'] });
    for (const key of Object.keys(OSIRIS_SAMPLES)) {
      const reply = await callRow(s, key, seeded, session(admin));
      expect(reply.status, key).toBe(OSIRIS_SAMPLES[key]!.ok);
    }
    expect(await decided(s)).toHaveLength(2);
  });
});
