import 'fake-indexeddb/auto';
import { SYNC_PULL_NOTIFICATION_INTERVAL_MS, SYNC_PULL_TIMEOUT_MS } from '#lib/configs/client.ts';
import { BookmarkPullErrorReason } from '#lib/errors/errors.ts';
import type { SyncDeviceMetadata, SyncPeer } from '#lib/models/sync.ts';
import type { PeerKeys } from '#lib/models/peer.ts';
import type { Story } from '#lib/models/story.ts';
import { mergeBookmarks, type BookmarkMergeResult } from '#lib/stores/bookmarks.ts';
import BookmarksDb from '#lib/stores/persistence/bookmarksDb.ts';
import { Cause, Effect, Exit, Option } from 'effect';
import { BehaviorSubject, Subject } from 'rxjs';
import { readable, writable } from 'svelte/store';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BookmarkSyncMessageKind,
  createBookmarkSync,
  type BookmarkSyncOptions,
} from '#lib/services/sync/bookmarks/bookmarkSync.ts';
import { derivePeerKeys, randomId } from '#lib/services/peer/protocol/peerCrypto.ts';
import { PeerFrameKind, type PeerFrameActivity, type PeerMessage } from '#lib/services/peer/protocol/peerFrames.ts';
import { createPeerSession } from '#lib/services/peer/protocol/peerSession.ts';
import type { PeerTransportFrame } from '#lib/services/peer/transport/peerTransport.ts';

const SECRET = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const SOURCE = 'source-peer-id-0000000';
const OTHER = 'other-peer-id-00000000';

function story(id: string, overrides: Partial<Story> = {}): Story {
  return {
    id,
    title: `Titel ${id}`,
    url: `https://orf.at/stories/${id}`,
    timestamp: '2026-11-30T10:00:00.000Z',
    source: 'news',
    isBookmarked: 1,
    isViewed: 0,
    ...overrides,
  };
}

function peer(peerId: string, deviceName: string): SyncPeer {
  return { peerId, deviceName, transport: 'Relay', connectedSince: 0 };
}

function createFakeClient(initialPeers: Array<SyncPeer>) {
  const messages = new Subject<PeerMessage>();
  const activity = new Subject<PeerFrameActivity>();
  const peers = writable(initialPeers);
  const sent: Array<{ to: string; kind: string; body: unknown }> = [];
  let sendResult = true;

  return {
    client: {
      send: async (to: string, kind: string, body: unknown) => {
        sent.push({ to, kind, body });
        return sendResult;
      },
      messages: messages.asObservable(),
      activity: activity.asObservable(),
      peers: { subscribe: peers.subscribe },
    },
    sent,
    peers,
    receive: (message: PeerMessage) => {
      activity.next({ from: message.from, kind: message.kind });
      messages.next(message);
    },
    chunk: (from: string, kind: string) => activity.next({ from, kind }),
    failSends: () => (sendResult = false),
  };
}

function createRequester(overrides: Partial<BookmarkSyncOptions> = {}) {
  const fake = createFakeClient([peer(SOURCE, 'Handy')]);
  const mergeStories = vi.fn(async (stories: ReadonlyArray<Story>): Promise<BookmarkMergeResult> => ({
    added: stories.length,
    markedViewed: 0,
  }));
  const sync = createBookmarkSync({
    client: fake.client,
    readStories: async () => [],
    mergeStories,
    notify: vi.fn(),
    ...overrides,
  });
  return { ...fake, sync, mergeStories };
}

async function requestIdOf(fake: { sent: Array<{ kind: string; body: unknown }> }) {
  await vi.waitFor(() => expect(fake.sent.some((entry) => entry.kind === BookmarkSyncMessageKind.Request)).toBe(true));
  const request = fake.sent.findLast((entry) => entry.kind === BookmarkSyncMessageKind.Request);
  return (request?.body as { requestId: string }).requestId;
}

function failureReason(
  exit: Exit.Exit<unknown, { readonly reason: BookmarkPullErrorReason }>,
): BookmarkPullErrorReason | undefined {
  if (Exit.isSuccess(exit)) {
    return undefined;
  }
  return Option.getOrUndefined(Cause.findErrorOption(exit.cause))?.reason;
}

describe('pullBookmarks', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends a sync-request with a random requestId and merges the matching response', async () => {
    const { sync, sent, receive, mergeStories } = createRequester();
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const requestId = await requestIdOf({ sent });

    receive({
      from: SOURCE,
      kind: BookmarkSyncMessageKind.Response,
      body: { requestId, stories: [story('A'), story('B')] },
    });

    expect(await pull).toEqual(Exit.succeed({ added: 2, markedViewed: 0, skippedInvalid: 0 }));
    expect(sent).toEqual([{ to: SOURCE, kind: BookmarkSyncMessageKind.Request, body: { requestId } }]);
    expect(requestId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(mergeStories).toHaveBeenCalledWith([story('A'), story('B')]);
  });

  it('skips and counts malformed stories', async () => {
    const { sync, sent, receive, mergeStories } = createRequester();
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const requestId = await requestIdOf({ sent });

    receive({
      from: SOURCE,
      kind: BookmarkSyncMessageKind.Response,
      body: { requestId, stories: [story('A'), { id: 'B', url: 'not a url' }, story('C')] },
    });

    expect(await pull).toEqual(Exit.succeed({ added: 2, markedViewed: 0, skippedInvalid: 1 }));
    expect(mergeStories).toHaveBeenCalledWith([story('A'), story('C')]);
  });

  it.each([
    ['an unknown requestId', () => randomId(), SOURCE],
    ['the right requestId from another peer', (requestId: string) => requestId, OTHER],
  ])('ignores a response with %s', async (_label, pickRequestId, from) => {
    const { sync, sent, receive, mergeStories, peers } = createRequester();
    peers.set([peer(SOURCE, 'Handy'), peer(OTHER, 'Laptop')]);
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const requestId = await requestIdOf({ sent });

    receive({
      from,
      kind: BookmarkSyncMessageKind.Response,
      body: { requestId: pickRequestId(requestId), stories: [] },
    });
    receive({ from: SOURCE, kind: BookmarkSyncMessageKind.Response, body: { requestId, stories: [story('A')] } });

    expect(await pull).toEqual(Exit.succeed({ added: 1, markedViewed: 0, skippedInvalid: 0 }));
    expect(mergeStories).toHaveBeenCalledTimes(1);
  });

  it('ignores a response for an already completed pull', async () => {
    const { sync, sent, receive, mergeStories } = createRequester();
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const requestId = await requestIdOf({ sent });
    receive({ from: SOURCE, kind: BookmarkSyncMessageKind.Response, body: { requestId, stories: [] } });
    await pull;

    const secondPull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const secondRequestId = await requestIdOf({ sent });
    receive({ from: SOURCE, kind: BookmarkSyncMessageKind.Response, body: { requestId, stories: [story('A')] } });
    receive({
      from: SOURCE,
      kind: BookmarkSyncMessageKind.Response,
      body: { requestId: secondRequestId, stories: [] },
    });

    expect(secondRequestId).not.toBe(requestId);
    expect(await secondPull).toEqual(Exit.succeed({ added: 0, markedViewed: 0, skippedInvalid: 0 }));
    expect(mergeStories.mock.calls).toEqual([[[]], [[]]]);
  });

  it('ignores a response after the pull timed out', async () => {
    vi.useFakeTimers();
    const { sync, sent, receive, mergeStories } = createRequester();
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const requestId = await requestIdOf({ sent });

    await vi.advanceTimersByTimeAsync(SYNC_PULL_TIMEOUT_MS);
    receive({ from: SOURCE, kind: BookmarkSyncMessageKind.Response, body: { requestId, stories: [story('A')] } });

    expect(failureReason(await pull)).toBe(BookmarkPullErrorReason.Timeout);
    expect(mergeStories).not.toHaveBeenCalled();
  });

  it('times out 20 s after the last received chunk', async () => {
    vi.useFakeTimers();
    const { sync, sent, chunk } = createRequester();
    let settled = false;
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE)).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);

    for (let index = 0; index < 3; index++) {
      await vi.advanceTimersByTimeAsync(SYNC_PULL_TIMEOUT_MS - 1);
      chunk(SOURCE, BookmarkSyncMessageKind.Response);
    }
    chunk(OTHER, BookmarkSyncMessageKind.Response);
    chunk(SOURCE, PeerFrameKind.Hello);
    await vi.advanceTimersByTimeAsync(SYNC_PULL_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(failureReason(await pull)).toBe(BookmarkPullErrorReason.Timeout);
  });

  it('fails with PeerLeft when the source leaves mid-transfer', async () => {
    const { sync, sent, chunk, peers, mergeStories } = createRequester();
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    await requestIdOf({ sent });
    chunk(SOURCE, BookmarkSyncMessageKind.Response);

    peers.set([]);

    expect(failureReason(await pull)).toBe(BookmarkPullErrorReason.PeerLeft);
    expect(mergeStories).not.toHaveBeenCalled();
  });

  it('fails with PeerLeft when the peer is not online', async () => {
    const { sync, sent } = createRequester();

    expect(failureReason(await Effect.runPromiseExit(sync.pullBookmarks(OTHER)))).toBe(
      BookmarkPullErrorReason.PeerLeft,
    );
    expect(sent).toEqual([]);
  });

  it('fails with TransferFailed when the request cannot be sent', async () => {
    const { sync, failSends } = createRequester();
    failSends();

    expect(failureReason(await Effect.runPromiseExit(sync.pullBookmarks(SOURCE)))).toBe(
      BookmarkPullErrorReason.TransferFailed,
    );
  });

  it('fails with TransferFailed while another pull is in progress', async () => {
    const { sync, sent, receive } = createRequester();
    const first = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const requestId = await requestIdOf({ sent });

    expect(failureReason(await Effect.runPromiseExit(sync.pullBookmarks(SOURCE)))).toBe(
      BookmarkPullErrorReason.TransferFailed,
    );

    receive({ from: SOURCE, kind: BookmarkSyncMessageKind.Response, body: { requestId, stories: [] } });
    expect(Exit.isSuccess(await first)).toBe(true);
  });

  it('fails with MergeFailed when the merge fails', async () => {
    const { sync, sent, receive } = createRequester({
      mergeStories: () => Promise.reject(new Error('write failed')),
    });
    const pull = Effect.runPromiseExit(sync.pullBookmarks(SOURCE));
    const requestId = await requestIdOf({ sent });

    receive({ from: SOURCE, kind: BookmarkSyncMessageKind.Response, body: { requestId, stories: [story('A')] } });

    const exit = await pull;
    expect(failureReason(exit)).toBe(BookmarkPullErrorReason.MergeFailed);
  });
});

describe('sync-request responder', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createSource() {
    const fake = createFakeClient([peer(SOURCE, 'Handy'), peer(OTHER, 'Laptop')]);
    const notify = vi.fn();
    const pendingReads: Array<() => void> = [];
    const readStories = vi.fn(
      () => new Promise<Array<Story>>((resolve) => pendingReads.push(() => resolve([story('A', { title: 'X' })]))),
    );
    createBookmarkSync({
      client: fake.client,
      readStories,
      mergeStories: vi.fn(),
      notify,
    });
    return { ...fake, notify, readStories, finishRead: () => pendingReads.splice(0).forEach((resolve) => resolve()) };
  }

  function request(requestId = randomId(), from = SOURCE): PeerMessage {
    return { from, kind: BookmarkSyncMessageKind.Request, body: { requestId } };
  }

  it('answers with the full stories table and only requestId and stories', async () => {
    const { receive, sent, finishRead } = createSource();
    const requestId = randomId();

    receive(request(requestId));
    finishRead();

    await vi.waitFor(() =>
      expect(sent).toEqual([
        {
          to: SOURCE,
          kind: BookmarkSyncMessageKind.Response,
          body: { requestId, stories: [story('A', { title: 'X' })] },
        },
      ]),
    );
  });

  it('shows a notification with the device name of the requester', () => {
    const { receive, notify } = createSource();

    receive(request(randomId(), OTHER));

    expect(notify).toHaveBeenCalledExactlyOnceWith('Laptop');
  });

  it('shows at most one notification per peer per 10 s', async () => {
    vi.useFakeTimers();
    const { receive, notify, finishRead } = createSource();

    for (const from of [SOURCE, SOURCE, OTHER]) {
      receive(request(randomId(), from));
      finishRead();
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(SYNC_PULL_NOTIFICATION_INTERVAL_MS - 1);
    receive(request());
    finishRead();
    await vi.advanceTimersByTimeAsync(1);
    receive(request());

    expect(notify.mock.calls).toEqual([['Handy'], ['Laptop'], ['Handy']]);
  });

  it('runs at most one response per peer at a time', async () => {
    const { receive, sent, readStories, finishRead } = createSource();

    receive(request());
    receive(request());
    receive(request(randomId(), OTHER));
    expect(readStories).toHaveBeenCalledTimes(2);
    finishRead();
    await vi.waitFor(() => expect(sent).toHaveLength(2));

    receive(request());
    expect(readStories).toHaveBeenCalledTimes(3);
  });

  it.each([[{}], [{ requestId: 'short' }], [null]])('ignores a request with body %j', (body) => {
    const { receive, readStories, notify } = createSource();

    receive({ from: SOURCE, kind: BookmarkSyncMessageKind.Request, body });

    expect(readStories).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('bookmark pull over sync sessions', () => {
  let keys: PeerKeys;
  let db: BookmarksDb;

  beforeAll(async () => {
    keys = await Effect.runPromise(derivePeerKeys(SECRET, 'test'));
  });

  beforeEach(() => {
    db = new BookmarksDb();
  });

  afterEach(async () => {
    await db.delete();
  });

  function connectPair() {
    const ids = [randomId(), randomId()] as const;
    const frames = new Map(ids.map((id) => [id, new Subject<PeerTransportFrame>()]));
    const relayPeers = new BehaviorSubject<ReadonlyArray<string>>(ids);
    const frameLimits = new Map<string, number>();

    const sessions = ids.map((id, index) =>
      createPeerSession<SyncDeviceMetadata>({
        transport: {
          send: (to, payload) => {
            const limit = frameLimits.get(to) ?? Infinity;
            if (limit > 0) {
              frameLimits.set(to, limit - 1);
              queueMicrotask(() => frames.get(to)?.next({ from: id, payload }));
            }
            return true;
          },
          onFrame: frames.get(id)!.asObservable(),
        },
        relayPeers: relayPeers.asObservable(),
        keys,
        peerId: id,
        metadata: { deviceName: index === 0 ? 'Laptop' : 'Handy' },
        decodeMetadata: (value) => value as SyncDeviceMetadata,
      }),
    );
    const clients = sessions.map((session) => ({
      send: session.send,
      messages: session.messages,
      activity: session.activity,
      peers: readable<Array<SyncPeer>>([], (set) => {
        const subscription = session.peers.subscribe((list) =>
          set(list.map(({ metadata, ...peer }) => ({ ...peer, deviceName: metadata.deviceName }))),
        );
        return () => subscription.unsubscribe();
      }),
    }));

    return {
      ids,
      clients,
      sessions,
      leave: (index: number) => {
        sessions[index].close();
        relayPeers.next(ids.filter((_, other) => other !== index));
      },
      limitFramesTo: (id: string, count: number) => frameLimits.set(id, count),
    };
  }

  async function waitForPeers(clients: ReturnType<typeof connectPair>['clients']) {
    await vi.waitFor(() => {
      for (const client of clients) {
        let count = 0;
        client.peers.subscribe((list) => (count = list.length))();
        expect(count).toBe(1);
      }
    });
  }

  it('pulls 2000 stories in chunks into the local table', async () => {
    const { ids, clients } = connectPair();
    await waitForPeers(clients);
    const remote = Array.from({ length: 2000 }, (_, index) =>
      story(`story-${String(index).padStart(4, '0')}`, { isViewed: index % 2 }),
    );
    await db.stories.bulkAdd([story('story-0000'), story('local-only')]);
    const notify = vi.fn();
    const chunks: Array<PeerFrameActivity> = [];
    clients[0].activity.subscribe((event) => chunks.push(event));

    const requester = createBookmarkSync({
      client: clients[0],
      readStories: async () => [],
      mergeStories: (stories) => mergeBookmarks(db, stories),
      notify: vi.fn(),
    });
    createBookmarkSync({ client: clients[1], readStories: async () => remote, mergeStories: vi.fn(), notify });

    const result = await Effect.runPromise(requester.pullBookmarks(ids[1]));

    expect(result).toEqual({ added: 1999, markedViewed: 0, skippedInvalid: 0 });
    expect(await db.stories.count()).toBe(2001);
    expect((await db.stories.get('story-0001'))?.isViewed).toBe(1);
    expect(chunks.filter((event) => event.kind === BookmarkSyncMessageKind.Response).length).toBeGreaterThan(20);
    expect(notify).toHaveBeenCalledExactlyOnceWith('Laptop');
  });

  it('leaves the local table unchanged when the source leaves mid-transfer', async () => {
    const { ids, clients, leave, limitFramesTo } = connectPair();
    await waitForPeers(clients);
    await db.stories.bulkAdd([story('A')]);
    const before = await db.stories.toArray();
    let chunks = 0;
    clients[0].activity.subscribe((event) => {
      if (event.kind === BookmarkSyncMessageKind.Response) {
        chunks++;
      }
    });
    const requester = createBookmarkSync({
      client: clients[0],
      readStories: async () => [],
      mergeStories: (stories) => mergeBookmarks(db, stories),
      notify: vi.fn(),
    });
    createBookmarkSync({
      client: clients[1],
      readStories: async () => Array.from({ length: 500 }, (_, index) => story(`remote-${index}`)),
      mergeStories: vi.fn(),
      notify: vi.fn(),
    });

    limitFramesTo(ids[0], 3);
    const pull = Effect.runPromiseExit(requester.pullBookmarks(ids[1]));
    await vi.waitFor(() => expect(chunks).toBe(3));
    leave(1);

    expect(failureReason(await pull)).toBe(BookmarkPullErrorReason.PeerLeft);
    expect(await db.stories.toArray()).toEqual(before);
  });
});
