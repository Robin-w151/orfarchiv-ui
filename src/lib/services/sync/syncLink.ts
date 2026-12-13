import { Effect, Result } from 'effect';
import { normalizeSecret } from '#lib/services/sync/protocol/syncCrypto.ts';

const SYNC_LINK_PATH = '/settings';
const SYNC_FRAGMENT_KEY = 'sync';
const SYNC_LINK_PROTOCOLS = new Set(['https:', 'http:']);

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

  return parseSecret(value);
}

export function parseSyncCode(value: string): SyncFragment {
  const secret = parseSecret(value);
  if (secret.type === SyncFragmentType.Secret) {
    return secret;
  }

  const trimmed = value.trim();
  const url = URL.canParse(trimmed) ? new URL(trimmed) : undefined;
  if (!url || !SYNC_LINK_PROTOCOLS.has(url.protocol) || url.pathname.replace(/\/$/, '') !== SYNC_LINK_PATH) {
    return { type: SyncFragmentType.None };
  }

  return parseSyncFragment(url.hash);
}

function parseSecret(value: string): SyncFragment {
  const result = Effect.runSync(Effect.result(normalizeSecret(value)));
  return Result.isSuccess(result)
    ? { type: SyncFragmentType.Secret, secret: result.success }
    : { type: SyncFragmentType.Invalid };
}
