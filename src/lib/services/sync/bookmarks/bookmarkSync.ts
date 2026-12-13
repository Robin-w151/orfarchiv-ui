import {
  SYNC_DEVICE_NAME_FALLBACK,
  SYNC_PULL_NOTIFICATION_INTERVAL_MS,
  SYNC_PULL_TIMEOUT_MS,
} from '#lib/configs/client.ts';
import { BookmarkPullError, BookmarkPullErrorReasons, type BookmarkPullErrorReason } from '#lib/errors/errors.ts';
import { Story } from '#lib/models/story.ts';
import type BookmarksDb from '#lib/stores/persistence/bookmarksDb.ts';
import { Effect, Option, Schema } from 'effect';
import { filter, type Subscription } from 'rxjs';
import { get } from 'svelte/store';
import type { SyncClient } from '#lib/services/sync/syncClient.ts';
import { randomId } from '#lib/services/sync/protocol/syncCrypto.ts';
import { SyncFrameKind, type SyncMessage } from '#lib/services/sync/protocol/syncFrames.ts';

export interface BookmarkMergePlan {
  readonly toAdd: Array<Story>;
  readonly toMarkViewed: Array<string>;
}

export interface BookmarkMergeResult {
  readonly added: number;
  readonly markedViewed: number;
}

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
  readonly reject: (reason: BookmarkPullErrorReason) => void;
  timer?: ReturnType<typeof setTimeout>;
  subscriptions: Array<Subscription | (() => void)>;
}

const RequestId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/));
const SyncRequestBody = Schema.Struct({ requestId: RequestId });
const SyncResponseBody = Schema.Struct({ requestId: RequestId, stories: Schema.Array(Schema.Unknown) });
const isSyncRequestBody = Schema.is(SyncRequestBody);
const isSyncResponseBody = Schema.is(SyncResponseBody);
const decodeStory = Schema.decodeUnknownOption(Story);

export function planBookmarkMerge(local: ReadonlyArray<Story>, remote: ReadonlyArray<Story>): BookmarkMergePlan {
  const localById = new Map(local.map((story) => [story.id, story]));
  const toAdd = new Map<string, Story>();
  const toMarkViewed = new Set<string>();

  for (const story of remote) {
    const existing = localById.get(story.id);
    if (!existing) {
      const planned = toAdd.get(story.id);
      if (!planned) {
        toAdd.set(story.id, { ...story, isBookmarked: 1, isViewed: story.isViewed === 1 ? 1 : 0 });
      } else if (story.isViewed === 1) {
        toAdd.set(story.id, { ...planned, isViewed: 1 });
      }
    } else if (story.isViewed === 1 && existing.isViewed !== 1) {
      toMarkViewed.add(story.id);
    }
  }

  return { toAdd: [...toAdd.values()], toMarkViewed: [...toMarkViewed] };
}

export function mergeBookmarks(db: BookmarksDb, remote: ReadonlyArray<Story>) {
  return db.transaction('rw', db.stories, async (): Promise<BookmarkMergeResult> => {
    const { toAdd, toMarkViewed } = planBookmarkMerge(await db.stories.toArray(), remote);
    if (toAdd.length > 0) {
      await db.stories.bulkAdd(toAdd);
    }
    if (toMarkViewed.length > 0) {
      await db.stories.where('id').anyOf(toMarkViewed).modify({ isViewed: 1 });
    }
    return { added: toAdd.length, markedViewed: toMarkViewed.length };
  });
}

export function decodeStories(items: ReadonlyArray<unknown>) {
  const stories: Array<Story> = [];
  let skippedInvalid = 0;
  for (const item of items) {
    const story = decodeStory(item);
    if (Option.isSome(story)) {
      stories.push(story.value);
    } else {
      skippedInvalid++;
    }
  }
  return { stories, skippedInvalid };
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
    if (message.kind === SyncFrameKind.SyncRequest) {
      void respond(message);
    } else if (message.kind === SyncFrameKind.SyncResponse) {
      handleResponse(message);
    }
  });

  function deviceNameOf(peerId: string) {
    return get(client.peers).find((peer) => peer.peerId === peerId)?.deviceName;
  }

  async function respond({ from, body }: SyncMessage) {
    if (!isSyncRequestBody(body) || responding.has(from)) {
      return;
    }
    responding.add(from);
    try {
      notifyPull(from);
      const stories = await readStories();
      await client.send(from, SyncFrameKind.SyncResponse, { requestId: body.requestId, stories });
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

  function handleResponse({ from, body }: SyncMessage) {
    if (!pending || pending.peerId !== from || !isSyncResponseBody(body) || body.requestId !== pending.requestId) {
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
    current.reject(reason);
  }

  function requestStories(peerId: string) {
    return new Promise<ReadonlyArray<unknown>>((resolve, reject) => {
      if (pending) {
        reject(BookmarkPullErrorReasons.transferFailed);
        return;
      }
      if (deviceNameOf(peerId) === undefined) {
        reject(BookmarkPullErrorReasons.peerLeft);
        return;
      }

      const current: PendingPull = { peerId, requestId: randomId(), resolve, reject, subscriptions: [] };
      pending = current;

      const restartTimer = () => {
        clearTimeout(current.timer);
        current.timer = setTimeout(() => failPull(current, BookmarkPullErrorReasons.timeout), timeoutMs);
      };
      restartTimer();

      current.subscriptions.push(
        client.activity
          .pipe(filter((event) => event.from === peerId && event.kind === SyncFrameKind.SyncResponse))
          .subscribe(() => {
            if (pending === current) {
              restartTimer();
            }
          }),
        client.peers.subscribe((peers) => {
          if (!peers.some((peer) => peer.peerId === peerId)) {
            failPull(current, BookmarkPullErrorReasons.peerLeft);
          }
        }),
      );

      client.send(peerId, SyncFrameKind.SyncRequest, { requestId: current.requestId }).then(
        (sent) => {
          if (!sent) {
            failPull(current, BookmarkPullErrorReasons.transferFailed);
          }
        },
        () => failPull(current, BookmarkPullErrorReasons.transferFailed),
      );
    });
  }

  function pullBookmarks(peerId: string) {
    return Effect.gen(function* () {
      const items = yield* Effect.tryPromise({
        try: () => requestStories(peerId),
        catch: (reason) => new BookmarkPullError({ reason: reason as BookmarkPullErrorReason }),
      });
      const { stories, skippedInvalid } = decodeStories(items);
      const result = yield* Effect.tryPromise({
        try: () => mergeStories(stories),
        catch: (cause) => new BookmarkPullError({ reason: BookmarkPullErrorReasons.mergeFailed, cause }),
      });
      return { ...result, skippedInvalid } satisfies BookmarkPullResult;
    });
  }

  function dispose() {
    subscription.unsubscribe();
    if (pending) {
      failPull(pending, BookmarkPullErrorReasons.transferFailed);
    }
  }

  return { pullBookmarks, dispose };
}

export type BookmarkSync = ReturnType<typeof createBookmarkSync>;
