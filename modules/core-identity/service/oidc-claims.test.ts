// The claim mapping of a provider (ADR 0059): table-driven, no database.
import { describe, expect, it } from 'vitest';
import { cleanText, mapClaims } from './oidc-claims.ts';
import type { IdentityClaims } from './oidc-token.ts';
import type { OidcProvider } from './settings.ts';

const provider: OidcProvider = {
  id: 'corp',
  displayName: 'Corp',
  issuer: 'https://idp.example.org',
  clientId: 'scorpion',
  scopes: ['openid'],
};
const claims = (
  raw: IdentityClaims['raw'],
  over: Partial<IdentityClaims> = {},
): IdentityClaims => ({
  subject: 's-1',
  email: typeof raw.email === 'string' ? raw.email : undefined,
  emailVerified: false,
  preferredUsername: undefined,
  authTime: undefined,
  raw,
  received: Object.keys(raw),
  ...over,
});

describe('mapClaims', () => {
  it('maps nothing without settings: no username source, no display name, no review', () => {
    expect(mapClaims(provider, claims({ name: 'Ada', email: 'a@example.org' }))).toEqual({
      usernameSource: undefined,
      displayName: undefined,
      email: 'a@example.org',
      emailVerified: false,
      review: [],
    });
  });

  it.each([
    ['a plain claim', 'name', { name: 'Ada Lovelace' }, 'Ada Lovelace'],
    ['the part before @', 'voperson_id', { voperson_id: 'ab12@community.example' }, 'ab12'],
    ['an address', 'email', { email: 'ada@example.org' }, 'ada'],
    ['a list, joined', 'nick', { nick: ['x', 'y'] }, 'x, y'],
    ['nothing for a missing claim', 'name', {}, undefined],
  ])('takes the username from %s', (_name, usernameClaim, raw, expected) => {
    expect(mapClaims({ ...provider, usernameClaim }, claims(raw)).usernameSource).toBe(expected);
  });

  it.each([
    ['the first claim with a value', ['name', 'given_name'], { given_name: 'Ada' }, 'Ada'],
    [
      'two claims joined',
      ['given_name family_name'],
      { given_name: 'Ada', family_name: 'Lovelace' },
      'Ada Lovelace',
    ],
    ['one half of a pair', ['given_name family_name'], { family_name: 'Lovelace' }, 'Lovelace'],
    ['control characters removed', ['name'], { name: 'Ada\u0000\nLovelace' }, 'Ada Lovelace'],
    ['a blank value skipped', ['name', 'cn'], { name: '   ', cn: 'Ada' }, 'Ada'],
    ['cut to 100 characters', ['name'], { name: 'x'.repeat(300) }, 'x'.repeat(100)],
    ['nothing', ['name'], {}, undefined],
  ])('takes the display name from %s', (_name, displayNameClaims, raw, expected) => {
    expect(mapClaims({ ...provider, displayNameClaims }, claims(raw)).displayName).toBe(expected);
  });

  it.each([
    ['verified by the provider', true, undefined, 'a@x.org', true],
    ['not verified', false, undefined, 'a@x.org', false],
    ['not verified, trust off', false, false, 'a@x.org', false],
    ['not verified, trusted', false, true, 'a@x.org', true],
    ['trusted, but no address', false, true, undefined, false],
  ])('counts an address %s', (_name, emailVerified, trustEmail, email, expected) => {
    const mapped = mapClaims(
      { ...provider, ...(trustEmail === undefined ? {} : { trustEmail }) },
      claims(email ? { email } : {}, { emailVerified, email }),
    );
    expect(mapped.emailVerified).toBe(expected);
  });

  it('lists the review claims in the order of the setting, cleaned, without missing ones', () => {
    const mapped = mapClaims(
      { ...provider, reviewClaims: ['org', 'missing', 'id', 'groups', 'long'] },
      claims({
        id: 'ab12@community.example',
        org: 'Example\tUniversity',
        groups: ['a', 'b'],
        long: 'y'.repeat(500),
      }),
    );
    expect(mapped.review).toEqual([
      { name: 'org', value: 'Example University' },
      { name: 'id', value: 'ab12@community.example' },
      { name: 'groups', value: 'a, b' },
      { name: 'long', value: 'y'.repeat(200) },
    ]);
  });
});

describe('cleanText', () => {
  it.each([
    ['  a  b ', 10, 'a b'],
    ['a\u0007b', 10, 'a b'],
    ['abcdef ', 4, 'abcd'],
    ['ab cd', 3, 'ab'],
  ])('%j (max %i) → %j', (value, max, expected) => {
    expect(cleanText(value, max)).toBe(expected);
  });
});
