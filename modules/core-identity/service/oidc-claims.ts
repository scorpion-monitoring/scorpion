// How the claims of an OIDC provider become an account (ADR 0059): which claim the username comes
// from, the display name, whether the address counts as verified, and what the approvers see. Pure:
// the provider's settings and the claims in, the mapped values out. A claim decides nothing about
// the account but these values; the identity is always `(provider, sub)`.
import type { IdentityClaims, RawClaims } from './oidc-token.ts';
import type { OidcProvider } from './settings.ts';
import { DISPLAY_NAME_MAX } from '../validation.ts';

/** Bounds of the values shown to approvers. */
export const REVIEW_VALUE_MAX = 200;

export interface ReviewClaim {
  name: string;
  value: string;
}

export interface MappedClaims {
  /** What the username is made from, before `cleanUsername`; undefined: today's chain. */
  usernameSource: string | undefined;
  displayName: string | undefined;
  email: string | undefined;
  /** The provider sent `email_verified: true`, or the provider is trusted (`trustEmail`). */
  emailVerified: boolean;
  /** The provider's `reviewClaims`, in their order; claims the provider did not send are left out. */
  review: ReviewClaim[];
}

/** Control characters out, whitespace collapsed, trimmed, cut to `max`. */
export function cleanText(value: string, max: number): string {
  return value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

function valueOf(raw: RawClaims, name: string): string | undefined {
  const value = raw[name];
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.join(', ') : value;
}

function displayName(raw: RawClaims, sources: readonly string[]): string | undefined {
  for (const source of sources) {
    const parts = source
      .split(' ')
      .map((name) => valueOf(raw, name))
      .filter((part): part is string => part !== undefined && part.trim().length > 0);
    const joined = cleanText(parts.join(' '), DISPLAY_NAME_MAX);
    if (joined.length > 0) return joined;
  }
  return undefined;
}

export function mapClaims(provider: OidcProvider, claims: IdentityClaims): MappedClaims {
  const { raw } = claims;
  const usernameClaim = provider.usernameClaim;
  const fromClaim = usernameClaim === undefined ? undefined : valueOf(raw, usernameClaim);
  const review: ReviewClaim[] = [];
  for (const name of provider.reviewClaims ?? []) {
    const value = valueOf(raw, name);
    if (value === undefined) continue;
    const cleaned = cleanText(value, REVIEW_VALUE_MAX);
    if (cleaned.length > 0) review.push({ name, value: cleaned });
  }
  return {
    // A value with "@" (an address, `HASH@COMMUNITY`) gives the part before it.
    usernameSource: fromClaim?.split('@')[0],
    displayName: displayName(raw, provider.displayNameClaims ?? []),
    email: claims.email,
    emailVerified:
      claims.email !== undefined && (claims.emailVerified || provider.trustEmail === true),
    review,
  };
}
