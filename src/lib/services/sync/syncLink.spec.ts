import { describe, expect, it } from 'vitest';
import { createSyncLink, parseSyncFragment, SyncFragmentType } from './syncLink';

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

describe('createSyncLink', () => {
  it('creates a settings link with the secret in the fragment', () => {
    const link = createSyncLink('https://orfarchiv.news', SECRET);

    expect(link).toBe(`https://orfarchiv.news/settings#sync=${SECRET}`);
    expect(parseSyncFragment(new URL(link).hash)).toEqual({ type: SyncFragmentType.Secret, secret: SECRET });
  });
});
