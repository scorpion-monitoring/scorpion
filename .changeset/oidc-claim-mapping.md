---
'scorpion': minor
---

OpenID Connect sign-in works with more providers, and approvers see who is asking (ADR-0059).

- **Discovery redirects.** A provider whose `/.well-known/openid-configuration` redirects (`301`, `302`, `303`, `307`, `308`) to another path on its own origin now works. At most 3 redirects are followed, never to another host, port or scheme. The configured issuer must still equal the document's `issuer` character for character, trailing slash included.
- **New optional provider settings** in `oidcProviders` (Administration → Settings → core.identity). Without them, a provider behaves as before:
  - `usernameClaim` (default `preferred_username`): the claim a new account's username is made from, using the part before `@` of its value.
  - `displayNameClaims` (default none): up to 3 claims; the first with a value becomes the display name of a new account. Two claims can be joined with a space, such as `given_name family_name`.
  - `trustEmail` (default `false`): treat the provider's addresses as verified even without `email_verified`. Such an address can then start the mail-confirmed linking of an existing account, and an approval policy counts it as verified. Turn it on only for a provider whose addresses you know are verified.
  - `reviewClaims` (default none): up to 10 claims shown to approvers, such as a community identifier or the home organisation.
  - `userinfo` (default `false`): at a first sign-in, also read the provider's userinfo endpoint, for providers that send some claims only there. Its `sub` must match the id_token's.
- **Which claims a provider sends:** a first sign-in logs `oidc claims received` with the claim names, never their values. Use it to choose the mapping.
- **Addresses a provider does not vouch for are now kept.** A provider that sends `email` without `email_verified: true` used to create accounts without an address. The address is now stored unverified and a verification mail is sent. If another account already holds the address, the new account is created without it and that account's holder gets a notice (`identity.oidc-address-in-use`, no link). The mail-confirmed linking only ever starts for an address the provider vouches for (or with `trustEmail`).
- **Approvers see what the provider sent.** The pending list (`GET /users/pending` gains `signIn`) and the "registration request" mail show the provider, the display name, the address marked "not confirmed" where it is, whether another account holds it, and the `reviewClaims`. This data is deleted when the account is approved or rejected.
- **Adding a provider after signing in with it first.** Someone who signed in at a provider before adding it to their existing account got a second, pending account, and the provider could then not be added from the profile (409). Adding it from the profile now moves the sign-in to the existing account and withdraws the pending one. This happens only if that account was never approved and has no other way to sign in. The audit trail records `identity.authMethod.moved@1`.
- One migration adds `identity_auth_method.review_claims`. Nothing needs to be configured.
