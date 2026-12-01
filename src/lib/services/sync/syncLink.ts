import { Effect, Result } from 'effect';
import { normalizeSecret } from './syncCrypto';

const SYNC_LINK_PATH = '/settings';
const SYNC_FRAGMENT_KEY = 'sync';

export const SyncFragmentType = {
  None: 'None',
  Invalid: 'Invalid',
  Secret: 'Secret',
} as const;

export type SyncFragment =
  | { readonly type: typeof SyncFragmentType.None }
  | { readonly type: typeof SyncFragmentType.Invalid }
  | { readonly type: typeof SyncFragmentType.Secret; readonly secret: string };

export function createSyncLink(origin: string, secret: string) {
  return `${origin}${SYNC_LINK_PATH}#${SYNC_FRAGMENT_KEY}=${secret}`;
}

export function parseSyncFragment(hash: string): SyncFragment {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const value = params.get(SYNC_FRAGMENT_KEY);
  if (value === null) {
    return { type: SyncFragmentType.None };
  }

  const result = Effect.runSync(Effect.result(normalizeSecret(value)));
  return Result.isSuccess(result)
    ? { type: SyncFragmentType.Secret, secret: result.success }
    : { type: SyncFragmentType.Invalid };
}
