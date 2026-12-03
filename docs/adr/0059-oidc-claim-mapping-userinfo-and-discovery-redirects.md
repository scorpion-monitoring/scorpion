# ADR-0059: OIDC claim mapping, userinfo and discovery redirects

- Status: Accepted
- Date: 2026-12-03
- Relates to: [ADR-0011](0011-oidc-login.md), [ADR-0026](0026-credential-rules-throttling-and-mail-confirmed-linking.md),
  [ADR-0029](0029-oidc-callback-failures-redirect-browsers.md), [ADR-0053](0053-migrated-accounts-are-claimed-at-the-first-sign-in.md)
- Plan: [oidc-claims-plan.md](../oidc-claims-plan.md)

## Context

Some standards-conformant OIDC providers could not be used, for two reasons.

1. **Discovery behind a redirect.** Some providers answer `<issuer>/.well-known/openid-configuration` with a redirect (for
   example `303`) to another path on the same origin, which serves the document. ADR-0011 fetched every provider document with no
   redirects, so every sign-in at such a provider ended in 502.
2. **Few or unusual claims.** Proxies in research and education federations often send `email` without `email_verified`, no
   `preferred_username`, a community identifier (such as `voperson_id`, `HASH@COMMUNITY`), a pairwise `sub`, and some claims only
   from userinfo. Scorpion read the id_token only, stored an address only when it was verified, and made the username from
   `preferred_username`. Such accounts were created as `user`, `user-3fa1`, … without an address, and the approver could not tell
   who was asking. An existing user who signed in through such a provider got a second, pending account, and that account then
   blocked adding the provider from the real account's profile (the identity belonged to it: 409), even after a rejection, until
   the account was purged.

## Decision (the maintainer, 2026-12-03)

1. **Discovery follows redirects on the issuer's origin.** At most 3, only `301`, `302`, `303`, `307` and `308`, only to a URL with
   the issuer's origin (scheme, host, port) that `isSecureUrl` accepts, never in a circle. The issuer check (character for
   character) applies to the document the redirects end at. The JWKS, the token and the userinfo requests still follow no redirect.
   No new setting: an explicit discovery URL per provider was the alternative, and it would be one more setting to get wrong.
2. **Per-provider claim mapping**, all optional, with the behaviour before as the default: `usernameClaim` (the part before `@`
   of its value), `displayNameClaims` (the first with a value; two may be joined), `trustEmail`, `reviewClaims` (shown to
   approvers) and `userinfo`. A claim decides nothing but these values; the identity stays `(provider, sub)`. A community
   identifier is not the key: a pairwise `sub` is stable for the client, and a second key would be a second way to be matched.
3. **An address the provider does not vouch for is kept, unverified.** When no account holds it, the new account stores it with
   `email_verified_at` null and the verification mail goes out, as for a password registration. This applies to every provider
   that sends `email` without `email_verified: true`, not only to mapped ones.
4. **An unverified address another account holds sends no link mail.** The maintainer first asked for the link mail of ADR-0026
   here. It was changed during planning: that mail carries a token, and the holder who confirms it adds the identity to their
   account. ADR-0026 accepts that because the provider vouched for the address. Without that, anybody who can type an address at a
   provider (or at an identity provider behind a proxy) could make a real "confirm this sign-in" mail reach any account holder,
   and a holder who confirms gives the sender's identity their account. Instead the new account is created **without** the
   address (exactly as for a free one, so the browser learns nothing about the holder), and the holder gets
   `identity.oidc-address-in-use`: no token, "if this was you, sign in and add the provider on your profile page". Adding a
   provider from the profile needs a sign-in there in the holder's own session, which proves control of the identity.
5. **`trustEmail`** is an explicit opt-in per provider for addresses the operator knows are verified although the provider does
   not say so. Such an address counts as verified everywhere: it is stored verified, it starts the mail-confirmed link of
   ADR-0026 (never a direct sign-in), and an approval policy sees `emailVerified: true`, so a policy that activates by address
   domain trusts it too. An ADR-0053 claim still needs the provider's own `email_verified`: a migrated account is claimed only on
   the provider's word.
6. **Approvers see what the provider sent.** The sign-in that creates a pending account keeps the display name, the address with
   whether it counts as verified, and the `reviewClaims` in `identity_auth_method.review_claims` (at most 4 KiB). The pending list
   and the approval mail show them. The data is personal and needed only for the decision: it is cleared when the account is
   approved or rejected, and an account an approval policy activates at once keeps none. Whether another account holds the
   address is shown to anyone who may list pending accounts; which account it is, only to a caller who may also read accounts.
7. **Userinfo, behind `userinfo`.** At a first sign-in only (an unknown `(provider, sub)`), the access token is sent to the
   discovered `userinfo_endpoint` with the limits of the other requests, no redirects, and JSON only (a signed answer is refused).
   Its `sub` must equal the id_token's (OIDC Core 5.3.2), or the sign-in is refused (`userinfo-subject`, shown as
   `verification-failed`). The id_token wins where both send a claim, and an id_token address is never made verified by userinfo.
8. **A profile link takes an identity over from a duplicate account.** When the identity belongs to an account that is `pending`
   or `rejected` and has no other way to sign in, the link moves it to the signed-in account and withdraws the duplicate
   (soft-deleted, `rejected`, review data and open mail tokens gone), in one transaction with the rows locked, and emits
   `identity.authMethod.moved@1` besides `identity.authMethod.linked@1`. It is safe because the link already requires the
   receiving account's session, a recent authentication and a complete sign-in at the provider in the same browser: the person
   has proved control of the identity, and the duplicate was never approved and holds nothing. Nothing is ever taken from an
   `active` or `deactivated` account or from one with another sign-in; that stays a 409.
9. **The names of the claims a provider sends are logged** at a first sign-in, never their values, so an operator can choose the
   mapping without decoding tokens.

Unchanged: the accepted id_token algorithms (`RS256`, `PS256`, `ES256`; a provider that signs with `HS*` must be configured to use
an asymmetric algorithm for the client), PKCE S256 always (a missing `code_challenge_methods_supported` is not checked), the
mail-confirmed link for verified addresses, and ADR-0053 claims.

## Consequences

- A provider that redirects discovery on its origin works with no configuration beyond its exact issuer.
- An operator maps a provider's claims in the settings; with none set, a provider behaves as before, except for decision 3: accounts
  from a provider that sends `email` without `email_verified` now get the address, unverified, and a verification mail.
- An existing user who signed in at a new provider first adds it from the profile, and the duplicate disappears from the pending list
  without an approver.
- One more column (`identity_auth_method.review_claims`), one more mail (`identity.oidc-address-in-use`, also in the inbox), one more
  event (`identity.authMethod.moved@1`, critical in the audit trail) and one more field in `GET /users/pending` (`signIn`).
- The verification of an address that the holder of another account verifies first fails at the unique index of verified
  addresses: the later confirmation is refused, never a 500.
