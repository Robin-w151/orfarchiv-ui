import {
  SYNC_DEVICE_NAME_FALLBACK,
  SYNC_PULL_NOTIFICATION_INTERVAL_MS,
  SYNC_PULL_TIMEOUT_MS,
} from '#lib/configs/client.ts';
import { BookmarkPullError, BookmarkPullErrorReason } from '#lib/errors/errors.ts';
import { Story } from '#lib/models/story.ts';
import type { SyncPeer } from '#lib/models/sync.ts';
import type { BookmarkMergeResult } from '#lib/stores/bookmarks.ts';
import { Effect, Option, Schema } from 'effect';
import { filter, type Subscription } from 'rxjs';
import { get } from 'svelte/store';
import type { SyncClient } from '#lib/services/sync/syncClient.ts';
import { randomId } from '#lib/services/peer/protocol/peerCrypto.ts';
import type { PeerMessage } from '#lib/services/peer/protocol/peerFrames.ts';

export const BookmarkSyncMessageKind = {
  Request: 'SyncRequest',
  Response: 'SyncResponse',
} as const;
export type BookmarkSyncMessageKind = (typeof BookmarkSyncMessageKind)[keyof typeof BookmarkSyncMessageKind];

export interface BookmarkPullResult extends BookmarkMergeResult {
  readonly skippedInvalid: number;
}

export interface BookmarkSyncOptions {
  readonly client: Pick<SyncClient, 'send' | 'messages' | 'activity' | 'peers'>;
  readonly readStories: () => Promise<ReadonlyArray<Story>>;
  readonly mergeStories: (stories: ReadonlyArray<Story>) => Promise<BookmarkMergeResult>;
  readonly notify: (deviceName: string) => void;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly notificationIntervalMs?: number;
}

interface PendingPull {
  readonly peerId: string;
  readonly requestId: string;
  readonly resolve: (stories: ReadonlyArray<unknown>) => void;
  readonly reject: (error: BookmarkPullError) => void;
  timer?: ReturnType<typeof setTimeout>;
  subscriptions: Array<Subscription | (() => void)>;
}

const RequestId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/));
const SyncRequestBody = Schema.Struct({ requestId: RequestId });
const SyncResponseBody = Schema.Struct({ requestId: RequestId, stories: Schema.Array(Schema.Unknown) });
const isSyncRequestBody = Schema.is(SyncRequestBody);
const isSyncResponseBody = Schema.is(SyncResponseBody);
const decodeStory = Schema.decodeUnknownOption(Story);

export function decodeStories(items: ReadonlyArray<unknown>) {
  const decoded = items.map((item) => Option.getOrUndefined(decodeStory(item)));
  const stories = decoded.filter((story) => story !== undefined);
  return { stories, skippedInvalid: decoded.length - stories.length };
}

export function createBookmarkSync({
  client,
  readStories,
  mergeStories,
  notify,
  now = Date.now,
  timeoutMs = SYNC_PULL_TIMEOUT_MS,
  notificationIntervalMs = SYNC_PULL_NOTIFICATION_INTERVAL_MS,
}: BookmarkSyncOptions) {
  const responding = new Set<string>();
  const lastNotified = new Map<string, number>();
  let pending: PendingPull | undefined;

  const subscription = client.messages.subscribe((message) => {
    if (message.kind === BookmarkSyncMessageKind.Request) {
      void respond(message);
    } else if (message.kind === BookmarkSyncMessageKind.Response) {
      handleResponse(message);
    }
  });

  function deviceNameOf(peerId: string) {
    return get(client.peers).find((peer) => peer.peerId === peerId)?.deviceName;
  }

  function isPeerOnline(peerId: string, peers: ReadonlyArray<SyncPeer> = get(client.peers)) {
    return peers.some((peer) => peer.peerId === peerId);
  }

  async function respond({ from, body }: PeerMessage) {
    if (!isSyncRequestBody(body) || responding.has(from)) {
      return;
    }
    responding.add(from);
    try {
      notifyPull(from);
      const stories = await readStories();
      await client.send(from, BookmarkSyncMessageKind.Response, { requestId: body.requestId, stories });
    } catch {
      return;
    } finally {
      responding.delete(from);
    }
  }

  function notifyPull(peerId: string) {
    const timestamp = now();
    const last = lastNotified.get(peerId);
    if (last !== undefined && timestamp - last < notificationIntervalMs) {
      return;
    }
    lastNotified.set(peerId, timestamp);
    notify(deviceNameOf(peerId) ?? SYNC_DEVICE_NAME_FALLBACK);
  }

  function handleResponse({ from, body }: PeerMessage) {
    if (pending?.peerId !== from || !isSyncResponseBody(body) || body.requestId !== pending.requestId) {
      return;
    }
    const { resolve } = pending;
    finishPull();
    resolve(body.stories);
  }

  function finishPull() {
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    for (const subscription of pending.subscriptions) {
      if (typeof subscription === 'function') {
        subscription();
      } else {
        subscription.unsubscribe();
      }
    }
    pending = undefined;
  }

  function failPull(current: PendingPull, reason: BookmarkPullErrorReason) {
    if (pending !== current) {
      return;
    }
    finishPull();
    current.reject(new BookmarkPullError({ reason }));
  }

  function requestStories(peerId: string) {
    return new Promise<ReadonlyArray<unknown>>((resolve, reject) => {
      if (pending) {
        reject(new BookmarkPullError({ reason: BookmarkPullErrorReason.TransferFailed }));
        return;
      }
      if (!isPeerOnline(peerId)) {
        reject(new BookmarkPullError({ reason: BookmarkPullErrorReason.PeerLeft }));
        return;
      }

      const current: PendingPull = { peerId, requestId: randomId(), resolve, reject, subscriptions: [] };
      pending = current;

      const restartTimer = () => {
        clearTimeout(current.timer);
        current.timer = setTimeout(() => failPull(current, BookmarkPullErrorReason.Timeout), timeoutMs);
      };
      restartTimer();

      current.subscriptions.push(
        client.activity
          .pipe(filter((event) => event.from === peerId && event.kind === BookmarkSyncMessageKind.Response))
          .subscribe(() => {
            if (pending === current) {
              restartTimer();
            }
          }),
        client.peers.subscribe((peers) => {
          if (!isPeerOnline(peerId, peers)) {
            failPull(current, BookmarkPullErrorReason.PeerLeft);
          }
        }),
      );

      client.send(peerId, BookmarkSyncMessageKind.Request, { requestId: current.requestId }).then(
        (sent) => {
          if (!sent) {
            failPull(current, BookmarkPullErrorReason.TransferFailed);
          }
        },
        () => failPull(current, BookmarkPullErrorReason.TransferFailed),
      );
    });
  }

  function pullBookmarks(peerId: string) {
    return Effect.gen(function* () {
      const items = yield* Effect.tryPromise({
        try: () => requestStories(peerId),
        catch: (error) =>
          error instanceof BookmarkPullError
            ? error
            : new BookmarkPullError({ reason: BookmarkPullErrorReason.TransferFailed, cause: error }),
      });
      const { stories, skippedInvalid } = decodeStories(items);
      const result = yield* Effect.tryPromise({
        try: () => mergeStories(stories),
        catch: (cause) => new BookmarkPullError({ reason: BookmarkPullErrorReason.MergeFailed, cause }),
      });
      return { ...result, skippedInvalid } satisfies BookmarkPullResult;
    });
  }

  function close() {
    subscription.unsubscribe();
    if (pending) {
      failPull(pending, BookmarkPullErrorReason.TransferFailed);
    }
  }

  return { pullBookmarks, close };
}

export type BookmarkSync = ReturnType<typeof createBookmarkSync>;
