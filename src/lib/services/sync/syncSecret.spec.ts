import { InvalidSyncSecretError } from '#lib/errors/errors.ts';
import { isValidSecret, normalizeSecret } from '#lib/services/sync/syncSecret.ts';
import { Effect, Result } from 'effect';
import { describe, expect, it } from 'vitest';

const SECRET = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_SECRET = '9b2c6e1a-7d4f-4a3b-8c5e-1f0a2b3c4d5e';

function run<A, E>(effect: Effect.Effect<A, E>) {
  return Effect.runPromise(Effect.result(effect));
}

function getOrThrow<A, E>(result: Result.Result<A, E>) {
  if (Result.isFailure(result)) {
    throw new Error('Expected success');
  }
  return result.success;
}

function getFailure<A, E>(result: Result.Result<A, E>) {
  if (Result.isSuccess(result)) {
    throw new Error('Expected failure');
  }
  return result.failure;
}

describe('syncSecret', () => {
  describe('isValidSecret', () => {
    it.each([
      [' 3F2504E0-4F89-41D3-9A0C-0305E82C3301 ', true],
      [SECRET, true],
      ['abc', false],
      ['', false],
      ['6ba7b810-9dad-11d1-80b4-00c04fd430c8', false],
    ])('checks %j', (input, expected) => {
      expect(isValidSecret(input)).toBe(expected);
    });
  });

  describe('normalizeSecret', () => {
    it.each([
      [' 3F2504E0-4F89-41D3-9A0C-0305E82C3301 ', SECRET],
      [SECRET, SECRET],
      ['\n9B2C6E1A-7d4f-4a3b-8C5E-1f0a2b3c4d5e\t', OTHER_SECRET],
    ])('normalizes %j', async (input, expected) => {
      expect(getOrThrow(await run(normalizeSecret(input)))).toBe(expected);
    });

    it.each([
      ['abc', 'not a uuid'],
      ['', 'empty'],
      ['6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'v1 uuid'],
      ['3f2504e0-4f89-51d3-9a0c-0305e82c3301', 'v5 uuid'],
      ['3f2504e0-4f89-41d3-7a0c-0305e82c3301', 'wrong variant'],
      ['00000000-0000-0000-0000-000000000000', 'nil uuid'],
      ['3f2504e04f8941d39a0c0305e82c3301', 'missing dashes'],
      ['3f2504e0-4f89-41d3-9a0c-0305e82c33011', 'too long'],
    ])('rejects %j (%s)', async (input) => {
      expect(getFailure(await run(normalizeSecret(input)))).toBeInstanceOf(InvalidSyncSecretError);
    });

    it('does not include the input in the error', async () => {
      const input = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
      const error = getFailure(await run(normalizeSecret(input)));
      expect(JSON.stringify(error)).not.toContain(input);
      expect(String(error)).not.toContain(input);
    });
  });
});
