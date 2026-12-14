import { describe, expect, it } from 'vitest';
import { createSyncLink, parseSyncCode, parseSyncFragment, SyncFragmentType } from '#lib/services/sync/syncLink.ts';

const SECRET = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('parseSyncFragment', () => {
  it.each([
    { hash: `#sync=${SECRET}`, expected: { type: SyncFragmentType.Secret, secret: SECRET } },
    { hash: `sync=${SECRET}`, expected: { type: SyncFragmentType.Secret, secret: SECRET } },
    { hash: `#sync=${SECRET.toUpperCase()}`, expected: { type: SyncFragmentType.Secret, secret: SECRET } },
    { hash: `#sync=%20${SECRET}%20`, expected: { type: SyncFragmentType.Secret, secret: SECRET } },
    { hash: '#other', expected: { type: SyncFragmentType.None } },
    { hash: '#other=value', expected: { type: SyncFragmentType.None } },
    { hash: '#', expected: { type: SyncFragmentType.None } },
    { hash: '', expected: { type: SyncFragmentType.None } },
    { hash: '#sync=', expected: { type: SyncFragmentType.Invalid } },
    { hash: '#sync', expected: { type: SyncFragmentType.Invalid } },
    { hash: '#sync=abc', expected: { type: SyncFragmentType.Invalid } },
    { hash: '#sync=6ba7b810-9dad-11d1-80b4-00c04fd430c8', expected: { type: SyncFragmentType.Invalid } },
  ])('parses "$hash"', ({ hash, expected }) => {
    expect(parseSyncFragment(hash)).toEqual(expected);
  });
});

describe('parseSyncCode', () => {
  const secret = { type: SyncFragmentType.Secret, secret: SECRET };

  it.each([
    { value: `https://orfarchiv.news/settings#sync=${SECRET}`, expected: secret },
    { value: `https://develop.orfarchiv.news/settings#sync=${SECRET}`, expected: secret },
    { value: `https://orfarchiv-git-x-robins-projects-bb10f956.vercel.app/settings#sync=${SECRET}`, expected: secret },
    { value: `http://localhost:3001/settings#sync=${SECRET}`, expected: secret },
    { value: `https://orfarchiv.news/settings/#sync=${SECRET}`, expected: secret },
    { value: ` https://orfarchiv.news/settings#sync=${SECRET.toUpperCase()} `, expected: secret },
    { value: SECRET, expected: secret },
    { value: ` ${SECRET.toUpperCase()}\n`, expected: secret },
    { value: `https://orfarchiv.news/settings#sync=abc`, expected: { type: SyncFragmentType.Invalid } },
    { value: `https://orfarchiv.news/settings#other=${SECRET}`, expected: { type: SyncFragmentType.None } },
    { value: `https://orfarchiv.news/settings?sync=${SECRET}`, expected: { type: SyncFragmentType.None } },
    { value: `https://orfarchiv.news/bookmarks#sync=${SECRET}`, expected: { type: SyncFragmentType.None } },
    { value: `https://example.com/login#sync=${SECRET}`, expected: { type: SyncFragmentType.None } },
    { value: `ftp://orfarchiv.news/settings#sync=${SECRET}`, expected: { type: SyncFragmentType.None } },
    { value: `javascript:alert(1)//settings#sync=${SECRET}`, expected: { type: SyncFragmentType.None } },
    { value: 'https://example.com', expected: { type: SyncFragmentType.None } },
    { value: '6ba7b810-9dad-11d1-80b4-00c04fd430c8', expected: { type: SyncFragmentType.None } },
    { value: 'WIFI:S:Netzwerk;T:WPA;P:geheim;;', expected: { type: SyncFragmentType.None } },
    { value: '', expected: { type: SyncFragmentType.None } },
  ])('parses "$value"', ({ value, expected }) => {
    expect(parseSyncCode(value)).toEqual(expected);
  });
});

describe('createSyncLink', () => {
  it('creates a settings link with the secret in the fragment', () => {
    const link = createSyncLink('https://orfarchiv.news', SECRET);

    expect(link).toBe(`https://orfarchiv.news/settings#sync=${SECRET}`);
    expect(parseSyncFragment(new URL(link).hash)).toEqual({ type: SyncFragmentType.Secret, secret: SECRET });
  });
});
