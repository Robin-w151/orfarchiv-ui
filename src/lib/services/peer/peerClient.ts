import { PEER_BYE_TIMEOUT_MS, PEER_RECONNECT_MAX_DELAY_MS, PEER_RECONNECT_MIN_DELAY_MS } from '#lib/configs/client.ts';
import { PeerConnectionClosedError } from '#lib/errors/errors.ts';
import {
  PeerConnectionErrorCode,
  PeerConnectionStatusType,
  type Peer,
  type PeerConnectionStatus,
  type PeerKeys,
} from '#lib/models/peer.ts';
import { RelayCloseCode, RelayErrorCode } from '#common/relay/relay.constants.ts';
import { logger } from '#lib/utils/logger.ts';
import { Cause, Duration, Effect, Fiber, Random, Schedule, type Scope } from 'effect';
import { Subject, combineLatest, firstValueFrom, take, type Subscription } from 'rxjs';
import { writable, type Readable } from 'svelte/store';
import {
  createRelayTransport,
  type RelayTransport,
  type RelayTransportClose,
} from '#lib/services/peer/transport/relayTransport.ts';
import { derivePeerKeys, randomId } from '#lib/services/peer/protocol/peerCrypto.ts';
import { PeerFrameKind, type PeerFrameActivity, type PeerMessage } from '#lib/services/peer/protocol/peerFrames.ts';
import { createPeerSession, type PeerSession } from '#lib/services/peer/protocol/peerSession.ts';
import {
  createPeerTransportRouter,
  type PeerTransportRouter,
} from '#lib/services/peer/transport/peerTransportRouter.ts';
import { createWebRtcTransport } from '#lib/services/peer/transport/webRtcTransport.ts';

export interface PeerClientConfig<TMetadata> {
  readonly secret: string;
  readonly metadata: TMetadata;
}

export interface PeerClientEnvironment<TMetadata> {
  readonly relayUrl: string | undefined;
  readonly namespace: string;
  readonly config: Readable<PeerClientConfig<TMetadata> | undefined>;
  readonly decodeMetadata: (value: unknown) => TMetadata | undefined;
  readonly createWebSocket: (url: string) => WebSocket;
  readonly isVisible: () => boolean;
  readonly isOnline: () => boolean;
  readonly subscribeConditions: (onChange: () => void) => () => void;
  readonly createPeerConnection?: (configuration: RTCConfiguration) => RTCPeerConnection;
  readonly iceServers?: ReadonlyArray<RTCIceServer>;
  readonly random?: () => number;
}

interface Connection<TMetadata> {
  readonly relayTransport: RelayTransport;
  readonly router: PeerTransportRouter;
  readonly session: PeerSession<TMetadata>;
  readonly joined: Promise<RelayTransportClose | undefined>;
  readonly subscriptions: Array<Subscription>;
}

const retrySchedule = Schedule.exponential(PEER_RECONNECT_MIN_DELAY_MS).pipe(
  Schedule.jittered,
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.millis(PEER_RECONNECT_MAX_DELAY_MS))),
  ),
);
const reconnectSchedule = Schedule.spaced(PEER_RECONNECT_MIN_DELAY_MS).pipe(Schedule.jittered);

function terminalError({ code, error }: RelayTransportClose) {
  if (code === RelayCloseCode.RoomFull || error === RelayErrorCode.RoomFull) {
    return PeerConnectionErrorCode.RoomFull;
  }
  if (code === RelayCloseCode.UnsupportedVersion || error === RelayErrorCode.UnsupportedVersion) {
    return PeerConnectionErrorCode.UnsupportedVersion;
  }
  return undefined;
}

export function createPeerClient<TMetadata>(environment: PeerClientEnvironment<TMetadata>) {
  const {
    relayUrl,
    namespace,
    config: configStore,
    decodeMetadata,
    createWebSocket,
    isVisible,
    isOnline,
    subscribeConditions,
    createPeerConnection,
    iceServers = [],
  } = environment;
  const random = environment.random ?? Math.random;
  const status = writable<PeerConnectionStatus>({ type: PeerConnectionStatusType.Disabled });
  const peers = writable<Array<Peer<TMetadata>>>([]);
  const messages = new Subject<PeerMessage>();
  const activity = new Subject<PeerFrameActivity>();

  let holders = 0;
  let config: PeerClientConfig<TMetadata> | undefined;
  let stopListening: Array<() => void> = [];
  let connection: Connection<TMetadata> | undefined;
  let activeSecret: string | undefined;
  let fiber: Fiber.Fiber<void> | undefined;
  let error: PeerConnectionErrorCode | undefined;
  let cachedKeys: { secret: string; keys: PeerKeys } | undefined;

  function acquire() {
    holders++;
    if (holders === 1) {
      start();
    }

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      holders--;
      if (holders === 0) {
        stop();
      }
    };
  }

  function start() {
    if (!relayUrl) {
      return;
    }
    stopListening = [
      configStore.subscribe((value) => {
        config = value;
        update();
      }),
      subscribeConditions(update),
    ];
  }

  function stop() {
    for (const unsubscribe of stopListening) {
      unsubscribe();
    }
    stopListening = [];
    config = undefined;
    disconnect();
    status.set({ type: PeerConnectionStatusType.Disabled });
  }

  function update() {
    if (holders === 0 || !relayUrl) {
      return;
    }

    const current = config;
    const secret = current?.secret;
    if (!current || !secret) {
      disconnect();
      status.set({ type: PeerConnectionStatusType.Disabled });
      return;
    }
    if (!isOnline() || !isVisible()) {
      disconnect();
      status.set({ type: PeerConnectionStatusType.Offline });
      return;
    }

    if (activeSecret === secret) {
      if (error) {
        status.set({ type: PeerConnectionStatusType.Error, code: error });
      } else {
        connection?.session.setMetadata(current.metadata);
      }
      return;
    }

    disconnect();
    activeSecret = secret;
    fiber = Effect.runFork(
      maintainConnection(relayUrl, secret, current.metadata).pipe(
        Effect.provideService(Random.Random, {
          nextDoubleUnsafe: random,
          nextIntUnsafe: () => Math.floor(random() * Number.MAX_SAFE_INTEGER),
        }),
      ),
    );
  }

  function maintainConnection(url: string, secret: string, initialMetadata: TMetadata) {
    return Effect.gen(function* () {
      status.set({ type: PeerConnectionStatusType.Connecting });
      const keys = yield* getKeys(secret);
      yield* runConnection(url, keys, initialMetadata).pipe(
        Effect.retry({ schedule: retrySchedule, while: (closed) => closed.code === undefined }),
        Effect.repeat(reconnectSchedule),
      );
    }).pipe(
      Effect.catchTag('PeerConnectionClosedError', ({ code }) =>
        Effect.sync(() => {
          if (code) {
            error = code;
            status.set({ type: PeerConnectionStatusType.Error, code });
          }
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          if (Cause.hasInterruptsOnly(cause)) {
            return;
          }
          logger.warn('Peer connection failed', Cause.pretty(cause));
          status.set({ type: PeerConnectionStatusType.Disabled });
        }),
      ),
    );
  }

  function runConnection(url: string, keys: PeerKeys, initialMetadata: TMetadata) {
    return Effect.scoped(
      Effect.gen(function* () {
        status.set({ type: PeerConnectionStatusType.Connecting });
        const current = yield* openConnection(url, keys, config?.metadata ?? initialMetadata);
        const closedBeforeJoin = yield* Effect.promise(() => current.joined);
        if (closedBeforeJoin) {
          return yield* Effect.fail(new PeerConnectionClosedError({ code: terminalError(closedBeforeJoin) }));
        }

        status.set({ type: PeerConnectionStatusType.Connected });
        const closed = yield* Effect.promise(() => firstValueFrom(current.relayTransport.onClose));
        const code = terminalError(closed);
        if (code) {
          return yield* Effect.fail(new PeerConnectionClosedError({ code }));
        }
        status.set({ type: PeerConnectionStatusType.Connecting });
      }),
    );
  }

  function openConnection(
    url: string,
    keys: PeerKeys,
    metadata: TMetadata,
  ): Effect.Effect<Connection<TMetadata>, never, Scope.Scope> {
    return Effect.acquireRelease(
      Effect.sync(() => createConnection(url, keys, metadata)),
      (current) => Effect.promise(() => closeConnection(current)),
    );
  }

  function createConnection(url: string, keys: PeerKeys, metadata: TMetadata) {
    const peerId = randomId();
    const relayTransport = createRelayTransport({ url, roomId: keys.roomId, peerId, createWebSocket });
    const directTransport = createPeerConnection
      ? createWebRtcTransport({
          iceServers,
          createPeerConnection,
          dataChannelLabel: namespace,
          sendSignal: (to, signal) => session.send(to, PeerFrameKind.Signal, signal),
        })
      : undefined;
    const router = createPeerTransportRouter({ peerId, relay: relayTransport, direct: directTransport });
    const session = createPeerSession({
      transport: router,
      relayPeers: relayTransport.onPeers,
      keys,
      peerId,
      metadata,
      decodeMetadata,
    });
    const subscriptions: Array<Subscription> = [];
    const joined = new Promise<RelayTransportClose | undefined>((resolve) => {
      subscriptions.push(
        relayTransport.onPeers.pipe(take(1)).subscribe(() => resolve(undefined)),
        relayTransport.onClose.pipe(take(1)).subscribe(resolve),
      );
    });
    const current: Connection<TMetadata> = { relayTransport, router, session, joined, subscriptions };
    connection = current;
    current.subscriptions.push(
      session.peers.subscribe((list) => router.setPeers(list.map((peer) => peer.peerId))),
      combineLatest([session.peers, router.transports]).subscribe(([list, transports]) =>
        peers.set(list.map((peer) => ({ ...peer, transport: transports.get(peer.peerId) ?? peer.transport }))),
      ),
      session.messages.subscribe((message) => {
        if (message.kind === PeerFrameKind.Signal) {
          router.handleSignal(message.from, message.body);
        } else {
          messages.next(message);
        }
      }),
      session.activity.subscribe((event) => activity.next(event)),
    );
    return current;
  }

  async function closeConnection(current: Connection<TMetadata>) {
    if (connection === current) {
      connection = undefined;
    }
    for (const subscription of current.subscriptions) {
      subscription.unsubscribe();
    }
    current.subscriptions.length = 0;
    peers.set([]);
    await Promise.race([current.session.sayBye(), delay(PEER_BYE_TIMEOUT_MS)]);
    current.router.close();
    current.relayTransport.close();
    current.session.close();
  }

  function getKeys(secret: string) {
    if (cachedKeys?.secret === secret) {
      return Effect.succeed(cachedKeys.keys);
    }
    return derivePeerKeys(secret, namespace).pipe(
      Effect.tap((keys) =>
        Effect.sync(() => {
          cachedKeys = { secret, keys };
        }),
      ),
    );
  }

  function disconnect() {
    activeSecret = undefined;
    error = undefined;
    if (fiber) {
      Effect.runFork(Fiber.interrupt(fiber));
      fiber = undefined;
    }
  }

  function send(peerId: string, kind: string, body: unknown) {
    return connection ? connection.session.send(peerId, kind, body) : Promise.resolve(false);
  }

  return {
    acquire,
    send,
    status: { subscribe: status.subscribe } satisfies Readable<PeerConnectionStatus>,
    peers: { subscribe: peers.subscribe } satisfies Readable<Array<Peer<TMetadata>>>,
    messages: messages.asObservable(),
    activity: activity.asObservable(),
  };
}

export type PeerClient<TMetadata> = ReturnType<typeof createPeerClient<TMetadata>>;

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
