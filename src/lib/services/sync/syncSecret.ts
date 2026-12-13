import { InvalidSyncSecretError } from '#lib/errors/errors.ts';
import { SyncSecret } from '#lib/models/sync.ts';
import { Effect, Schema } from 'effect';

const isSyncSecret = Schema.is(SyncSecret);

export function isValidSecret(input: string) {
  return isSyncSecret(input.trim().toLowerCase());
}

export function normalizeSecret(input: string) {
  const secret = input.trim().toLowerCase();
  if (!isSyncSecret(secret)) {
    return Effect.fail(new InvalidSyncSecretError({ message: 'Sync secret must be a UUIDv4' }));
  }
  return Effect.succeed(secret);
}
