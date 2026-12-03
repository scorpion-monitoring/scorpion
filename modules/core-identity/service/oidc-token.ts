// id_token validation (ADR 0011). `arctic` only decodes a token; the signature and every claim are
// checked here, with `jose` for the JWS part. A failure is an `InvalidIdToken` carrying a reason
// code for the log; the caller is only told that the sign-in could not be verified.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import { InvalidIdToken } from './oidc-errors.ts';
import { PROTOCOL_CLAIMS } from './settings.ts';
import { SUBJECT_MAX } from '../validation.ts';

/** Signature algorithms we accept. Never `none`, never the HMAC family (that is algorithm confusion). */
export const ID_TOKEN_ALGORITHMS = ['RS256', 'PS256', 'ES256'];
/** How far clocks may differ (seconds), for `exp`, `nbf` and `iat`. */
export const CLOCK_SKEW_SECONDS = 60;

export interface IdTokenExpectation {
  issuer: string;
  clientId: string;
  /** SHA-256 (base64url) of the nonce this login sent. */
  nonceHash: string;
  now: Date;
  /**
   * Set for a re-authentication (ADR 0025): the login must have happened at the provider no
   * earlier than this (the time the request was made, less the clock skew). The id_token must then
   * carry `auth_time`, and it must not be older.
   */
  authTimeNotBefore?: Date;
}

export interface IdentityClaims {
  subject: string;
  email: string | undefined;
  /** True only when the provider sent the boolean `true`. */
  emailVerified: boolean;
  preferredUsername: string | undefined;
  /** When the person authenticated at the provider (seconds since the epoch), if the id_token says. */
  authTime: number | undefined;
  /**
   * The claims about the person that are text: a string, or a list of strings. Bounded (`rawClaims`),
   * and never the protocol claims. The claim mapping of a provider reads from here (ADR 0059).
   */
  raw: RawClaims;
  /** The names of every claim the token carried (at most 100), for the log; never the values. */
  received: string[];
}

export type RawClaims = Record<string, string | string[]>;

const RAW_MAX_CLAIMS = 100;
const RAW_MAX_LENGTH = 500;
const RAW_MAX_ITEMS = 20;

/**
 * The text claims of a token or a userinfo answer: at most 100, each a string of at most 500
 * characters or a list of at most 20 of them. Anything else (numbers, objects, longer values) is left
 * out, as are the protocol claims.
 */
export function rawClaims(source: Record<string, unknown>): RawClaims {
  const raw: RawClaims = {};
  let count = 0;
  for (const [name, value] of Object.entries(source)) {
    if (count >= RAW_MAX_CLAIMS) break;
    if (PROTOCOL_CLAIMS.has(name) || name.length > 100) continue;
    if (typeof value === 'string' && value.length > 0 && value.length <= RAW_MAX_LENGTH) {
      raw[name] = value;
      count++;
    } else if (
      Array.isArray(value) &&
      value.length > 0 &&
      value.length <= RAW_MAX_ITEMS &&
      value.every((item) => typeof item === 'string' && item.length <= RAW_MAX_LENGTH)
    ) {
      raw[name] = value as string[];
      count++;
    }
  }
  return raw;
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;

const sha256 = (value: string) => createHash('sha256').update(value).digest('base64url');

function fromJose(error: unknown): InvalidIdToken {
  if (error instanceof errors.JWTExpired) return new InvalidIdToken('expired');
  if (error instanceof errors.JWTClaimValidationFailed) {
    switch (error.claim) {
      case 'iss':
        return new InvalidIdToken('issuer');
      case 'aud':
        return new InvalidIdToken('audience');
      case 'nbf':
        return new InvalidIdToken('not-yet-valid');
      default:
        return new InvalidIdToken('claims');
    }
  }
  if (error instanceof errors.JWSSignatureVerificationFailed)
    return new InvalidIdToken('signature');
  if (error instanceof errors.JOSEAlgNotAllowed) return new InvalidIdToken('algorithm');
  if (error instanceof errors.JWKSNoMatchingKey) return new InvalidIdToken('unknown-key');
  return new InvalidIdToken('malformed'); // includes keys we cannot use and tokens that do not parse
}

/**
 * Verifies an id_token against a key set and what this login expects. Returns the few claims we
 * use. Throws `InvalidIdToken`, whatever the reason, and nothing else.
 */
export async function verifyIdToken(
  idToken: string,
  keys: JSONWebKeySet,
  expected: IdTokenExpectation,
): Promise<IdentityClaims> {
  let payload: JWTPayload;
  try {
    const result = await jwtVerify(idToken, createLocalJWKSet(keys), {
      issuer: expected.issuer,
      audience: expected.clientId,
      algorithms: ID_TOKEN_ALGORITHMS,
      clockTolerance: CLOCK_SKEW_SECONDS,
      currentDate: expected.now,
      requiredClaims: ['exp', 'iat', 'sub'],
    });
    payload = result.payload;
  } catch (error) {
    throw fromJose(error);
  }

  // `iat` is not in the past-only checks of jose: a token from the future is as wrong as an expired one.
  if (typeof payload.iat !== 'number') throw new InvalidIdToken('claims');
  if (payload.iat > expected.now.getTime() / 1000 + CLOCK_SKEW_SECONDS) {
    throw new InvalidIdToken('iat');
  }

  // With several audiences the token says whom it was issued to in `azp`, and that must be us.
  // With one audience an `azp` that is present must still be us (OIDC Core §3.1.3.7).
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const azp = (payload as { azp?: unknown }).azp;
  if (azp !== undefined && azp !== expected.clientId) throw new InvalidIdToken('azp');
  if (audiences.length > 1 && azp === undefined) throw new InvalidIdToken('azp');

  const nonce = (payload as { nonce?: unknown }).nonce;
  if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 256) {
    throw new InvalidIdToken('nonce');
  }
  const given = Buffer.from(sha256(nonce));
  const wanted = Buffer.from(expected.nonceHash);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    throw new InvalidIdToken('nonce');
  }

  const subject = text(payload.sub, SUBJECT_MAX);
  if (subject === undefined) throw new InvalidIdToken('claims');

  const claims = payload as Record<string, unknown>;
  const authTime =
    typeof claims.auth_time === 'number' && Number.isFinite(claims.auth_time)
      ? claims.auth_time
      : undefined;
  if (expected.authTimeNotBefore !== undefined) {
    // With `max_age` in the request the provider must send `auth_time` (OIDC Core 3.1.3.7). A
    // provider that ignored `prompt=login` answers from its own session and sends an old one.
    if (authTime === undefined) throw new InvalidIdToken('auth-time-missing');
    if (authTime < expected.authTimeNotBefore.getTime() / 1000) {
      throw new InvalidIdToken('auth-time-stale');
    }
  }
  return {
    subject,
    email: text(claims.email, 254),
    emailVerified: claims.email_verified === true,
    preferredUsername: text(claims.preferred_username, 200),
    authTime,
    raw: rawClaims(claims),
    received: Object.keys(claims).slice(0, 100),
  };
}

/**
 * The claims of a sign-in with the userinfo answer added (ADR 0059). The caller has checked that the
 * answer's `sub` is the id_token's. The id_token wins: userinfo only fills what it lacks. The address
 * and whether it is verified come from the same source, so an id_token address is never made
 * verified by userinfo.
 */
export function mergeUserinfo(
  claims: IdentityClaims,
  userinfo: Record<string, unknown>,
): IdentityClaims {
  const fromUserinfo = claims.email === undefined ? text(userinfo.email, 254) : undefined;
  return {
    ...claims,
    email: claims.email ?? fromUserinfo,
    emailVerified:
      fromUserinfo === undefined ? claims.emailVerified : userinfo.email_verified === true,
    preferredUsername: claims.preferredUsername ?? text(userinfo.preferred_username, 200),
    raw: { ...rawClaims(userinfo), ...claims.raw },
  };
}
