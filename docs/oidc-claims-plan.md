# Plan: OIDC providers that redirect discovery and send few claims

Status: **decided, 2026-12-03.** The decisions are in §2. Decision 2 was changed on one point, and decision 5 added, during
planning; the reason is in §2. Built on `feature/oidc-claim-mapping`; where the build differs from the plan, §12 says so.

Scope: `modules/core-identity` (OIDC sign-in, settings, approval, mails), its admin UI, the ADR, the
module README and the ASVS chapters V6 and V10. One branch, `feature/oidc-claim-mapping` from `dev`, one
pull request, then the next minor release. This is a generic extension of the OIDC connection: nothing
in the code, the tests, the docs or the changeset names a particular provider or instance.

Code references are for `dev` at `a2f8a05` (v0.19.0).

## 1. The problem

Some standards-conformant OIDC providers cannot be used with Scorpion today. There are two reasons.

### 1.1 Discovery behind a redirect

Some providers answer the standard discovery URL `<issuer>/.well-known/openid-configuration` with a
redirect (for example `303`) to another path **on the same origin**, which then serves the document.
The document's `issuer` is still exactly the configured issuer.

Scorpion refuses every redirect:

- [oidc-provider.ts:101](../modules/core-identity/service/oidc-provider.ts) builds the discovery URL.
- `getJson` ([oidc-provider.ts:67-94](../modules/core-identity/service/oidc-provider.ts)) fetches with
  `redirect: 'error'`. Any failure becomes `ProviderUnavailable` (502). The file header (lines 1-3)
  states "no redirects" as a rule.
- The issuer check ([oidc-provider.ts:103-105](../modules/core-identity/service/oidc-provider.ts))
  compares the document's `issuer` with the configured one character for character. Operators must
  configure the issuer exactly as the document states it, including whether it ends in `/`.

As a result, every sign-in at such a provider ends in `ProviderUnavailable`.

### 1.2 Few or unusual claims

Some providers, typically proxies in research and education federations:

- send `email` **without `email_verified`**;
- send **no `preferred_username`**;
- identify people by a community identifier claim (for example `voperson_id`, formatted
  `HASH@COMMUNITY`), which may not be listed in `claims_supported`;
- offer `name`, `given_name`, `family_name`, a home organisation (`schac_home_organization`,
  `organization_name`) and `eduperson_*` claims;
- issue a **pairwise `sub`**, which is stable for one client only;
- may put some claims only in the **userinfo** response and not in the ID token;
- may list `code_challenge_methods_supported` as missing although they accept S256;
- may list HMAC algorithms (`HS*`) in `id_token_signing_alg_values_supported`.

What Scorpion does with that today:

- **Claims come from the ID token only.** There is no userinfo call
  ([oidc-token.ts:111-133](../modules/core-identity/service/oidc-token.ts)). The identity key is
  `(provider, sub)` in `identity_auth_method`. `email` is read, `emailVerified` is
  `email_verified === true`, and `preferredUsername` comes from `preferred_username`.
- **Provisioning** ([oidc.ts:232-278](../modules/core-identity/service/oidc.ts)) stores an address
  only if it is verified. So these accounts are created **without an address**.
- **Username** ([username.ts:21-31](../modules/core-identity/service/username.ts)): taken from
  `preferred_username`, else from the local part of the verified address, else `user`. These
  accounts become `user`, `user-3fa1`, and so on.
- **Approval:** new accounts are `pending`, and the administrators get the mail
  `identity.registration-request` with only the username and (if verified) the address. With no
  name and no address, the approver cannot tell who is asking.
- **Linking to an existing account** by address needs a verified address
  ([oidc.ts:298-318](../modules/core-identity/service/oidc.ts)). It then sends a link mail with a
  token to the account's own address (ADR-0026, ASVS 6.8.1). With these providers it never happens,
  so an existing user who signs in through such a provider gets a **second, separate, pending
  account**. Manual linking from the profile works (`oidc-link.ts`, `addIdentity … via: 'profile'`).
- **Migrated accounts** (ADR-0053, `account-claim.ts`) need `email_verified` and
  `preferred_username` from the provider named in the claim. This plan does not change them.

## 2. Decisions

| #   | Question                                                                  | Decision                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | How to reach discovery behind a redirect                                  | **Follow redirects for discovery only**: at most 3 hops, https only (http only for localhost, as `isSecureUrl` allows), and only to the issuer's own origin. The issuer check still applies to the final document. JWKS, token and userinfo requests keep `redirect: 'error'`. No new setting.                                                            |
| 2   | What to do with an address the provider does not vouch for                | **Store it on the new account as unverified.** If no other account holds the address, send the verification mail, as a password registration does. If another account holds it, **do not send the link mail**. Instead, send the holder a notice without a token, and create the new account without an address (§4.4).                                   |
| 3   | What the approver sees                                                    | **Store what the provider sent and show it on the pending list** (and in the approval mail). Cleared when the account is approved or rejected.                                                                                                                                                                                                            |
| 4   | Userinfo                                                                  | **Build it now**, behind a per-provider setting that is off by default.                                                                                                                                                                                                                                                                                   |
| 5   | A duplicate pending account that holds the identity someone wants to link | **Linking from the profile takes the identity over** from an account that is `pending` or `rejected` and has no other sign-in, and soft-deletes that account, in one transaction (§4.8). Added after planning found that a duplicate blocks linking: it holds `(provider, sub)`, and a rejected account keeps it until it is purged (30 days by default). |

**Why decision 2 changed for an address another account holds.** The link mail of ADR-0026 carries a
single-use token. When the holder of the account confirms it while signed in, the provider identity
is added to their account. That risk is acceptable only because the provider **vouched** for the
address. When the provider does not vouch, anybody who can type an address at the provider (or at a
community identity provider behind it) can make a "confirm this sign-in" mail reach any account
holder. A holder who confirms gives the sender's identity access to their account: an account
takeover by phishing that Scorpion itself delivers. A notice without a token tells the holder the
same thing ("sign in and add this provider from your profile"). Linking from the profile needs a
fresh sign-in at the provider in the holder's own session, which proves that the holder controls
that identity. The existing link mail stays for addresses the provider vouches for, and for providers
with `trustEmail` on (§4.3).

## 3. Discovery redirects (decision 1)

### 3.1 Change

In [oidc-provider.ts](../modules/core-identity/service/oidc-provider.ts):

- `getJson(url, follow?)` takes an optional `follow: { origin: string; maxHops: number }`. Without
  it, the behaviour is today's (`redirect: 'error'`).
- With it, it fetches with `redirect: 'manual'` in a loop:
  - status 301, 302, 303, 307 or 308 with a `Location` header: cancel the body, resolve `Location`
    against the current URL (`new URL(location, current)`), and require `isSecureUrl(next)` and
    `new URL(next).origin === follow.origin`. Then fetch `next`, at most `maxHops` times;
  - another 3xx, a missing `Location`, a URL seen before (loop), another origin, a non-secure URL or
    one hop too many: `ProviderUnavailable`;
  - anything else is handled as today (status, size limit, timeout, JSON).
- `discovery()` calls `getJson(url, { origin: new URL(provider.issuer).origin, maxHops: 3 })`. The
  timeout applies to each request. The issuer check, the cache (`DISCOVERY_TTL_MS`, keyed by id and
  issuer) and the single-flight stay as they are.
- `keys()` (JWKS), the token exchange (arctic) and the new userinfo request (§5) do not follow
  redirects.
- The file header changes to: "no redirects, except same-origin ones for discovery".
- Nothing about a redirect reaches the caller or the log beyond today's `ProviderUnavailable`. The
  URL is operator configuration and is not repeated.

Node's `fetch` (undici) returns the real 3xx response, with its headers, for `redirect: 'manual'`.
The real-server test in §3.2 proves this, because the stubbed tests cannot.

### 3.2 Tests

In [oidc-provider.test.ts](../modules/core-identity/service/oidc-provider.test.ts). The existing test
at line 44 asserts `redirect: 'error'` for discovery. It changes to assert `redirect: 'manual'` for
discovery and `redirect: 'error'` for JWKS. Add table-driven cases:

- a same-origin 303 (absolute and relative `Location`) is followed, and the document is used;
- 301, 302, 307 and 308 are followed too;
- a redirect to another host, another port or another scheme (https → http) is refused;
- a 3xx without `Location` is refused;
- a loop (A → B → A) is refused;
- 4 hops are refused, 3 are followed;
- the final document with an `issuer` other than the configured one is refused (tag
  `[ASVS-10.5.3]`);
- a redirect on the JWKS URL is still refused.

Add one test against a real local `node:http` server on `127.0.0.1` that answers discovery with a
`303`, to prove the undici behaviour. Also extend the test provider of `apps/web/e2e/oidc.spec.ts`
to serve discovery through a same-origin `303`, so the browser journey runs through the redirect.

## 4. Claim mapping and unverified addresses (decisions 2 and 3)

### 4.1 New provider settings

These go into `oidcProviderSchema` in
[settings.ts](../modules/core-identity/service/settings.ts). The fields are flat (not a nested
object) so the existing settings form renders them without a new widget. Each gets a `.meta` title
and description. All are optional, and their defaults keep today's behaviour.

| Setting             | Type, limits                    | Default | Meaning                                                                                                                                                                                                                                 |
| ------------------- | ------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `usernameClaim`     | claim name                      | unset   | The claim the username of a new account is made from. Unset: `preferred_username`. If the value contains `@`, only the part before it is used (so `email` gives the local part). Falls back to today's chain when the claim is missing. |
| `displayNameClaims` | list of claim names, at most 3  | `[]`    | The display name of a new account: the first claim with a non-empty value. An entry may join two claims with a space, as in `given_name family_name`. Empty: no display name (today).                                                   |
| `trustEmail`        | boolean                         | `false` | Treat the provider's `email` as verified even without `email_verified: true`. See §4.3.                                                                                                                                                 |
| `reviewClaims`      | list of claim names, at most 10 | `[]`    | Claims shown to approvers on the pending list and in the approval mail (for example `voperson_id`, `schac_home_organization`, `organization_name`).                                                                                     |
| `userinfo`          | boolean                         | `false` | Also read the userinfo endpoint at a first sign-in (§5).                                                                                                                                                                                |

A claim name matches `^[A-Za-z][A-Za-z0-9_.:-]{0,99}$`. `sub`, `iss`, `aud`, `exp`, `iat`, `nbf`,
`nonce`, `azp`, `at_hash`, `c_hash` and `auth_time` are refused, because they are protocol claims,
not data about the person.

Settings already stored stay valid, because every new field has a default. Check that
`core.settings` and its tests accept the widened schema, and that `pnpm scorpion docs:export` lists
the new fields.

### 4.2 Reading and mapping claims

- **`oidc-token.ts`:** `IdentityClaims` gets `raw: Record<string, string | string[]>`. It holds only
  the claims that the provider's settings refer to, plus `email`, `email_verified`, `name`,
  `given_name` and `family_name`. A value is kept if it is a string (at most 500 characters) or an
  array of at most 20 such strings; anything else is left out. `verifyIdToken` takes the list of
  wanted names as a parameter. The other fields of `IdentityClaims` stay as they are.
- **New pure module `service/oidc-claims.ts`:** `mapClaims(provider, claims)` returns
  `{ usernameSource, displayName, email, emailVerified, review }`:
  - `emailVerified` is `email_verified === true`, or `true` if `trustEmail` is on and an address is
    present;
  - `displayName`: the first entry of `displayNameClaims` that gives a non-empty value. Control
    characters are removed, whitespace is collapsed, and the result is cut to 100 characters (the
    DB check `identity_user_display_name_length`);
  - `review`: `[{ name, value }]` in the order of `reviewClaims`. An array is joined with `, `.
    Control characters are removed, and each value is cut to 200 characters. Missing claims are
    left out.

  Table-driven unit tests cover every rule above.

- **`username.ts`:** `usernameBase` takes the mapped source first, then `preferred_username`, then
  the local part of the address (verified or not, since a username grants nothing), then `user`.
  Everything still goes through `cleanUsername` and `usernameCandidates`.
- **Claim names in the log:** at a first sign-in (unknown `(provider, sub)`), log at `info`, once per
  sign-in, the **names** of the claims that arrived in the ID token and in userinfo, never their
  values (`'oidc claims received'`, `{ provider, idToken: [...], userinfo: [...] }`). This lets an
  operator see what a provider delivers without decoding tokens.

### 4.3 `trustEmail`

- When on, the address counts as verified everywhere: provisioning stores it verified, a matching
  account triggers today's link mail with a token (the `check-mail` flow; nothing logs straight into
  the account), and the approval policy sees `emailVerified: true`.
- ADR-0053 claims are unaffected: they are bound to the provider named in the claim, and they also
  need `preferred_username`.
- The README and the ADR say that turning it on makes the provider's addresses as trusted as
  verified ones, including by an approval policy that activates accounts by address domain. It is
  for providers whose addresses the operator knows are verified, even though they do not say so.

### 4.4 Provisioning with an unverified address (decision 2)

In `login()` and `provision()` in [oidc.ts](../modules/core-identity/service/oidc.ts), for an unknown
`(provider, sub)` with mapped claims `m`:

1. **`m.emailVerified` and an account holds the address:** as today. Try the ADR-0053 claim, else
   `linking.request(...)` (link mail with a token) and `check-mail`.
2. **`m.emailVerified` and no account holds it:** as today. Provision with the address verified.
3. **Address not verified and no account holds it** (`users.findByEmail` finds none, deleted ones
   included, matching `assertFree`):
   - provision with `email` set and `emailVerified: false`;
   - in the provisioning transaction, call `recovery.startVerificationIn(tx, id, email, …)`, as
     `accounts.register` does ([accounts.ts:232](../modules/core-identity/service/accounts.ts)). The
     address's mail budget is spent first, and with no budget left the token is stored but no mail
     is sent;
   - the approval policy sees `emailVerified: false`;
   - the sign-in ends as any new account does (pending, or signed in if the policy activated it).
4. **Address not verified and another account holds it:**
   - provision **without** an address (the address goes into the review data, §4.5). `assertFree`
     would otherwise refuse with 409, and the browser would learn that the address is known;
   - in the same transaction, send the holder the new mail `identity.oidc-address-in-use` (§4.6),
     subject to the holder's address budget, and only if the holder is not deleted, rejected or
     deactivated;
   - no link mail and no token;
   - the browser sees the same outcome as in case 3 (pending, or signed in), so it learns nothing
     about the holder;
   - if the person is the holder, they sign in to their existing account and add the provider from
     the profile. That link takes the identity over from the new pending account (§4.8), so nobody
     has to act on the duplicate.
5. **No address:** as today.

Things to check while building it:

- `startVerificationIn` and `confirmEmail` work for a pending account (a password registration
  already does this).
- `confirmEmail` copes with the unique index `identity_user_email_verified_uidx` if another account
  verified the same address in the meantime (look at
  [recovery.ts:390-410](../modules/core-identity/service/recovery.ts)). It must answer 400 or 409,
  never 500.
- The unverified address is used nowhere that needs a verified one. A password reset needs a local
  account, which these accounts don't have. Linking and the ADR-0053 claim already require
  `emailVerified`. Check that `core.notifications` and the mails in this module don't treat an
  unverified address as confirmed.

This also changes behaviour for every provider that already sends `email` without
`email_verified`: such accounts now get their address (unverified) and a verification mail. The
changeset says so.

### 4.5 Review data (decision 3)

- **Storage:** a new nullable column `review_claims jsonb` on `identity_auth_method`, with the check
  `review_claims is null or octet_length(review_claims::text) <= 4096`. Add a migration
  (`pnpm db:generate --filter @scorpion/core-identity`). Shape, validated with Zod before writing:

  ```ts
  {
    displayName?: string;
    email?: string;          // what the provider sent
    emailVerified: boolean;  // after mapping
    claims: { name: string; value: string }[]; // reviewClaims, in order, at most 10
  }
  ```

- **Written** in the provisioning transaction, for every account created by an OIDC sign-in,
  whatever its status.
- **Cleared** (`null`) in `approval.ts`'s `decide()` for approve and reject, in the same transaction,
  when an administrator deactivates an account that still has it, and when a link takes the identity
  over (§4.8). It is personal data that is
  needed only for the review. It goes with the account when the account is purged (cascade).
- **Shown:**
  - `ApprovalService.listPending` gets `signIn: { provider, providerName, displayName?, email?,
emailVerified, addressHeldBy?, claims[] } | null`. `providerName` is the configured
    `displayName`, or the id if the provider is no longer configured. `addressHeldBy` is the
    username of the account that currently holds the address, looked up at list time (case 4).
    Check that the permission `core.identity.user.list-pending` may see other accounts' usernames
    (the approver role can list users); if not, show only "held by another account".
  - The internal route `GET /users/pending` gets the field. Regenerate the client
    (`pnpm openapi:generate`) and update the contract test.
  - [ui/admin/Users.svelte](../modules/core-identity/ui/admin/Users.svelte) shows it under each pending
    account: provider, display name, address with "not confirmed" when unverified, "address belongs to
    account X" for case 4, and the review claims as a name/value list. Text only, no `{@html}`. Add
    messages in `ui/admin/messages.ts` (en, de).
- The pending account's own `displayName` is set from the mapping (§4.2), so it also shows where
  usernames are shown with display names.

### 4.6 Mails

- **`identity.registration-request`** (to administrators,
  [mail-templates.ts:69](../modules/core-identity/service/mail-templates.ts)) gets optional
  `applicantDisplayName`, `providerName`, `applicantEmailVerified` and `providerClaims`
  (`[{ name, value }]`, at most 10, values at most 200 characters). The body names the provider,
  marks an unconfirmed address ("not confirmed") and lists the claims, in en and de.
  `mailAdministrators` ([registration-notice.ts](../modules/core-identity/service/registration-notice.ts))
  takes the review data as an optional argument. The password registration passes nothing and its
  mail stays as it is.
- **New `identity.oidc-address-in-use`** (to the holder in case 4). It is modelled on
  `identity.register-attempt` (mandatory, category `security`, no token). Data: `providerName`,
  `signInUrl`, `profileUrl`. Text: someone signed in at {provider} with this address. Nothing was
  linked or changed. If this was you, sign in and add {provider} from your profile. If not, ignore
  this mail. en and de. Add it to the template map and to the snapshot tests.
- Update the mail template snapshots.

### 4.7 Pending page

[ui/PendingApproval.svelte](../modules/core-identity/ui/PendingApproval.svelte) gets one line (en,
de): if you already have an account here, sign in with it and add this sign-in provider from your
profile. This account request is then withdrawn automatically (§4.8).

### 4.8 Taking an identity over from a duplicate account (decision 5)

**The problem.** A person who signs in at a provider before linking it to their existing account gets
a new pending account. That account owns the auth method `(provider, sub)`. Linking from the profile
then signs in at the provider again, gets the same `sub`, and `addIdentityIn`
([identity-link.ts:24-36](../modules/core-identity/service/identity-link.ts)) refuses with 409
(`already-linked`). Rejecting the duplicate doesn't help: rejection soft-deletes the account, and its
auth method stays until the cleanup job purges it (`retention.purgeAfterDays`, 30 by default). This
happens with every provider and in every case of §4.4, and it already happens today.

**The rule.** In the profile link (`link()` in [oidc.ts](../modules/core-identity/service/oidc.ts),
`via: 'profile'`), if the identity belongs to another account, the link may move it to the
signed-in account when **all** of these hold:

- the other account's status is `pending` or `rejected`. An `active` or `deactivated` account,
  including a soft-deleted one with status `active`, is never taken from;
- that identity is the other account's **only** auth method (no password, no other provider);
- the signed-in account has no sign-in at that provider yet (today's `sameProvider` check stays).

Otherwise the link is refused with 409 as today.

**Why it is safe.**

- The link flow already requires a session of the target account, a recent authentication (ASVS
  7.5.1), and a complete sign-in at the provider in the same browser (PKCE, state, nonce, full ID
  token validation). So the person has proved, just now, that they control the identity.
- The duplicate was created by that same identity and is waiting for approval or was rejected. It
  never signed in, holds no role (the default role is granted only to accounts that are active on
  creation, or at approval) and owns no data.
- Nothing can move an identity away from an account that has been approved.
- The mail-confirmed link (ADR-0026) and the ADR-0053 claim don't change. They only ever add an
  identity that no account holds.

**The write.** It is one `ctx.db.tx()`, in `identity-link.ts` as `takeOverIdentityIn` (or as an
option of `addIdentityIn`), so all linking still goes through one place:

1. Lock the auth method row and the other account's user row (`for update`). Check the rule again
   under the lock: an approver may be approving the duplicate at the same moment.
   `approval.ts`'s `decide()` also locks the user row, so whichever comes second sees the other's
   result. A duplicate that was just approved is refused.
2. Set the auth method's `user_id` to the signed-in account. Set `review_claims` to `null` and
   `last_login_at` to `null`.
3. Soft-delete the duplicate: `deleted_at = now()`, and status `rejected` if it was `pending`. Delete
   its open mail tokens (an address verification from §4.4 case 3). The cleanup job purges it later,
   as any rejected account.
4. Emit `identity.authMethod.linked@1` (`via: 'profile'`) for the signed-in account, and the new
   event `identity.authMethod.moved@1` with `{ provider, fromUserId, fromUsername, toUserId,
toUsername }`. The payload carries no `sub` and no claims. Declare the event in the manifest. Check
   that `core.audit` records it (its event list or its generic handler), and add it to `core.audit`'s
   README if events are listed there.

The duplicate disappears from the pending list. The approval mail that was already sent stays sent.
An approver who opens the link finds nothing left to decide.

**Unchanged.** `startLink` and its permission (`core.identity.auth-method.link`), the session-only
rule, the rate limit and the callback codes stay as they are. The browser sees `linked` as for any
link, and the profile shows the provider.

## 5. Userinfo (decision 4)

- **Discovery:** `discoverySchema` accepts an optional `userinfo_endpoint` (https, as the other
  endpoints are), and `Discovery` gets `userinfoEndpoint?: string`.
- **`ProviderClient.userinfo(provider, discovery, accessToken)`:**
  - `GET` with `Authorization: Bearer <token>` and `Accept: application/json`;
  - the same timeout and 1 MiB limit, and `redirect: 'error'`;
  - only `application/json` (with any `charset`) is accepted. A signed or encrypted answer
    (`application/jwt`) is refused;
  - the answer must be an object with a string `sub`.

  Every failure is `ProviderUnavailable`. The access token is never logged.

- **When:** only in `login()`, only for an unknown `(provider, sub)`, and only when `userinfo` is on.
  Known identities, links and re-authentications don't need it. The access token comes from the
  arctic `tokens.accessToken()` of the exchange in `complete()`, which passes it to `login()`.
- **Checks:** userinfo `sub` must equal the ID token's `sub` (OIDC Core 5.3.2). Otherwise the
  sign-in is refused with `InvalidIdToken('userinfo-subject')`, which the browser sees as the
  existing code `verification-failed` (ADR-0029's fixed list does not change). Add the reason to the
  log reasons.
- **Merging:** the same `raw` extraction as for the ID token (§4.2). ID token values win, and
  userinfo only fills claims the ID token lacks. `email_verified` counts only as the boolean `true`.
- **Startup:** the `system.ready` handler that names providers without a client secret also logs
  providers with `userinfo: true` whose discovery has no `userinfo_endpoint`. A sign-in at such a
  provider is `ProviderUnavailable`.

## 6. Unchanged on purpose

- **Identity key** stays `(provider, sub)`. A pairwise `sub` is stable for one client, so a new client
  id at the provider means new identities. The README says so. Community identifiers such as
  `voperson_id` are for the username, the display name and the review, never the key.
- **ID token algorithms** stay `RS256`, `PS256`, `ES256` (`ID_TOKEN_ALGORITHMS`). HMAC would make
  the client secret a signing key (algorithm confusion). A provider that signs with `HS*` fails with
  reason `algorithm`, and the operator must ask it to use an asymmetric algorithm for the client.
  The README says so.
- **PKCE:** Scorpion always sends S256. A missing `code_challenge_methods_supported` in the
  discovery document is not checked, and that stays so.
- **ADR-0053 claims** and the link mail for verified addresses do not change.
- **Identities of approved accounts** are never moved. §4.8 moves an identity only away from a
  `pending` or `rejected` account whose only sign-in it is.

## 7. Tests

Integration tests run against real Postgres (Testcontainers), with the factories from
`packages/testing`:

- `oidc-provider.test.ts`: §3.2, and userinfo (JSON accepted, JWT refused, no redirect, size limit,
  timeout, missing `sub`).
- `oidc-claims.test.ts` (new, table-driven): §4.2.
- `username.test.ts`: the mapped claim, `@` handling, the fallback chain.
- `oidc-accounts.test.ts`, one case each:
  - a provider without `email_verified` and `preferred_username`, with `usernameClaim`,
    `displayNameClaims` and `reviewClaims` set: a useful username, the display name, the stored
    review data, and the approval mail with the claims and "not confirmed";
  - §4.4 case 3: the address is stored unverified and a verification mail is queued; confirming it
    verifies the address;
  - §4.4 case 4: no address on the new account, `identity.oidc-address-in-use` to the holder, **no
    link token is issued**, and the browser outcome equals case 3 (tag `[ASVS-6.8.1]`);
  - `trustEmail` off and on: on, an address that an account holds gives `check-mail` and a link
    token;
  - userinfo: claims fill gaps, the ID token wins over userinfo, a different `sub` is refused (tag
    `[ASVS-10.5.2]`), userinfo down is `ProviderUnavailable`, and no userinfo call for a known
    identity;
  - a rollback case: a failing outbox in provisioning rolls back the user, the auth method with its
    review data, the verification token and the mails.
- `approval.test.ts`: `listPending` returns `signIn` (with `addressHeldBy`). Approve and reject clear
  the review data. The denied-permission case stays.
- `oidc-link.test.ts` (or `oidc-accounts.test.ts`), for §4.8:
  - the identity is taken over from a `pending` duplicate: the auth method moves, the duplicate is
    soft-deleted and `rejected`, its review data and mail tokens are gone, it leaves the pending
    list, and both events are emitted (tag `[ASVS-10.5.2]`);
  - takeover from a `rejected` (soft-deleted) duplicate succeeds;
  - refused with 409, nothing changed, when the holder is `active`, `deactivated`, or soft-deleted
    with status `active`;
  - refused when the duplicate has another auth method (a password or a second provider);
  - refused when the signed-in account already has a sign-in at that provider;
  - an approval of the duplicate and a takeover at the same time: exactly one wins (two concurrent
    transactions);
  - a rollback case: a failing outbox leaves the auth method with the duplicate and the duplicate
    pending;
  - the end-to-end path of §4.4 case 4: a first sign-in creates the duplicate, the holder signs in to
    the existing account, links the provider, and can then sign in with it.
- `mail-templates.test.ts` and snapshots: both templates in en and de.
- `settings.test.ts`: defaults, limits, refused protocol claim names, old stored settings still
  parse.
- Contract test for `GET /users/pending`.
- E2E `apps/web/e2e/oidc.spec.ts`: discovery through a `303` (§3.2). If the test provider can be
  configured per run, also a first sign-in without `email_verified` that shows the review data on
  the pending list.

## 8. ASVS and security docs

`modules/core-identity/**` is a scoped path, so the chapter files change in the same PR:

- [v10-oauth-oidc.yaml](security/asvs/v10-oauth-oidc.yaml):
  - **10.5.3:** discovery follows same-origin redirects only, and the issuer check runs on the final
    document;
  - **10.5.2:** userinfo `sub` must equal the ID token `sub`. A provider's address alone links
    nothing; an unverified one does not even send a link mail;
  - **10.2.2:** the endpoints of the final discovery document are on the issuer's origin only for
    discovery. The other endpoints are taken from the document as before.
  - **10.5.2:** also note that an identity is moved between accounts only by its proven controller,
    in a recently authenticated session, and only away from a `pending` or `rejected` account whose
    only sign-in it is (§4.8), with its tagged test.
- [v6-authentication.yaml](security/asvs/v6-authentication.yaml), **6.8.1:** the link mail only for
  addresses the provider vouches for, or with `trustEmail`. Otherwise a notice without a token, and
  the new tagged test.
- [authentication.md](security/authentication.md): the OIDC rows (unverified addresses,
  `trustEmail`, userinfo) and the test table.
- Tag the new tests, run `pnpm test` and `CI=true pnpm test:e2e`, then `pnpm security:asvs --write`.
  The human fields (`assessor`, `second_pass`, `reviewer`, `assessment_type`, `assessed_commit`)
  stay untouched.

## 9. Docs

- **ADR-0059** "OIDC claim mapping, userinfo and discovery redirects", next to ADR-0011, 0026 and 0053. It covers the five decisions, the change to decision 2 and why, `trustEmail` and its risk,
  the identity takeover and why it is safe, and why the key stays `(provider, sub)`.
- **Module README** ([modules/core-identity/README.md](../modules/core-identity/README.md)), OIDC
  section:
  - the new settings with their defaults;
  - taking an identity over from a duplicate account (§4.8) and the event
    `identity.authMethod.moved@1` (also in the Events row);
  - the issuer must equal the discovery document's `issuer` exactly (trailing slash included);
  - same-origin discovery redirects;
  - unverified addresses and the verification mail;
  - pairwise subjects;
  - accepted algorithms;
  - how to read the logged claim names.

  Also add the column to the tables, the new mail and the changed `GET /users/pending` response.

- **Changeset** (`pnpm changeset`, package `scorpion`, minor), for operators:
  - the new provider settings and their defaults;
  - discovery redirects;
  - existing providers that send `email` without `email_verified` now store it unverified and send a
    verification mail;
  - approvers see what the provider sent;
  - adding a provider from the profile now works after a first sign-in at it has created a pending
    account; that account is withdrawn.

## 10. Order of work

Commit messages follow `core-identity: <imperative summary>`.

1. Discovery redirects and their tests (§3).
2. Settings schema, `oidc-claims.ts`, the `raw` claims, username (§4.1, §4.2), with unit tests.
3. Migration and provisioning cases 1-5, verification mail, the new mail, `trustEmail` (§4.3, §4.4,
   §4.6).
4. Review data: storage, clearing, `listPending`, route, client, admin UI, approval mail, pending
   page (§4.5, §4.7).
5. Identity takeover from a duplicate account, and the new event (§4.8).
6. Userinfo (§5).
7. ADR, README, ASVS, security docs, changeset (§8, §9).
8. `pnpm check`, the full unit suite (the guards for branding, defect-01 and the authorization doc
   live in other packages), `CI=true pnpm test:e2e`, `pnpm security:asvs`. Then the PR, with the
   ASVS chapter files changed.

Rough size: 800-1000 changed lines of non-test code, one PR.

## 11. Done when

- A release with release notes contains §3-§5.
- The PR description lists the new settings with names and defaults (§4.1), for operators who
  configure a provider.
- With a provider that redirects discovery and sends neither `email_verified` nor
  `preferred_username`, a first sign-in gives a pending account with a useful username and display
  name. The approver sees the provider's data on the pending list and in the mail, and the applicant
  gets a verification mail.
- An existing user who signed in at the provider first, and so has a duplicate pending account, can
  add the provider from the profile. The duplicate is withdrawn without an approver's help.

## 12. As built

Built on `feature/oidc-claim-mapping`, ADR-0059. The plan held, except for these points:

- **Settings are optional without a schema default** (`usernameClaim`, `displayNameClaims`, `trustEmail`, `reviewClaims`,
  `userinfo`). An absent one is read as its default in the code. This keeps stored settings and every place that builds a provider
  as they were. The list of refused protocol claims also has `jti`, `acr`, `amr` and `sid`.
- **The claims kept from a token** (`IdentityClaims.raw`) are every text claim about the person (at most 100; strings of at most
  500 characters or lists of at most 20), not only the ones the settings name. It is simpler, and the mapping reads only the names
  it is given. `IdentityClaims.received` holds the names for the log.
- **Review data is written only for an account created `pending`.** An account an approval policy activates at once keeps none, so
  deactivation has nothing to clear (only active accounts can be deactivated).
- **Who sees the holder of an address:** `addressInUse` goes to every caller who may list pending accounts. `addressHeldBy` (the
  username) goes only to one who also holds `core.identity.user.read`, as `docs/security/authorization.md` allows. The field table
  there has a row for `signIn`.
- **The approval mail** marks an address "not confirmed" for a provider sign-in only. A password registration's mail is unchanged.
- **`identity.oidc-address-in-use`** also goes to the holder's inbox, as `identity.register-attempt` does (`INBOX_TEMPLATES`, and the
  README of core.notifications).
- **ADR-0053 claims** still get the provider's own `email_verified`, not `trustEmail`, so a migrated account is claimed only on the
  provider's own word.
- **The pending page:** a provider sign-in that waits shows `PendingApproval` (not the sign-in page's error alert). It now takes
  `viaProvider`, which replaces "The password is right" with a sentence that fits a provider sign-in and adds the hint to add the
  provider from the profile.
- **Userinfo without an endpoint** is refused at the sign-in (`ProviderUnavailable`, reason `userinfo-unavailable` in the log). It is
  not reported at start-up, because that would mean a network call to every provider when the server starts.
- **The stub provider** (`packages/testing`) can now send extra id_token claims, answer userinfo (also with another `sub` or as a JWT),
  redirect discovery and leave the userinfo endpoint out. It issues a random access token per code, and
  `apps/server/src/oidc-routes.test.ts` checks that none of them reaches a log.
- **`confirmEmail`** already refused an address that another account holds (400, also when the unique index decides a race). It needed
  no change.
