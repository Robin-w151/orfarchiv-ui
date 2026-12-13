import { PEER_BYE_TIMEOUT_MS, PEER_RECONNECT_MAX_DELAY_MS, PEER_RECONNECT_MIN_DELAY_MS } from '#lib/configs/client.ts';
import {
  PeerConnectionErrorCode,
  PeerConnectionStatusType,
  type Peer,
  type PeerConnectionStatus,
  type PeerKeys,
} from '#lib/models/peer.ts';
import { RelayCloseCode, RelayErrorCode } from '#common/relay/relay.constants.ts';
import { Effect, Exit } from 'effect';
import { Subject, combineLatest, take, type Subscription } from 'rxjs';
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
  readonly subscriptions: Array<Subscription>;
}

export function getReconnectDelay(attempt: number, random: () => number = Math.random) {
  const delay = Math.min(PEER_RECONNECT_MAX_DELAY_MS, PEER_RECONNECT_MIN_DELAY_MS * 2 ** attempt);
  return Math.round(delay / 2 + (random() * delay) / 2);
}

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
  let generation = 0;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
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
    void connect(secret, current.metadata);
  }

  async function connect(secret: string, metadata: TMetadata) {
    const currentGeneration = ++generation;
    status.set({ type: PeerConnectionStatusType.Connecting });

    const keys = await getKeys(secret);
    if (currentGeneration !== generation || !relayUrl) {
      return;
    }
    if (!keys) {
      status.set({ type: PeerConnectionStatusType.Disabled });
      return;
    }

    const peerId = randomId();
    const relayTransport = createRelayTransport({ url: relayUrl, roomId: keys.roomId, peerId, createWebSocket });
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
    const current: Connection<TMetadata> = { relayTransport, router, session, subscriptions: [] };
    connection = current;
    current.subscriptions.push(
      relayTransport.onPeers.pipe(take(1)).subscribe(() => {
        attempt = 0;
        status.set({ type: PeerConnectionStatusType.Connected });
      }),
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
      relayTransport.onClose.subscribe((close) => handleClose(current, secret, close)),
    );
  }

  async function getKeys(secret: string) {
    if (cachedKeys?.secret === secret) {
      return cachedKeys.keys;
    }
    const exit = await Effect.runPromiseExit(derivePeerKeys(secret, namespace));
    if (Exit.isFailure(exit)) {
      return undefined;
    }
    cachedKeys = { secret, keys: exit.value };
    return exit.value;
  }

  function handleClose(closed: Connection<TMetadata>, secret: string, close: RelayTransportClose) {
    if (connection !== closed) {
      return;
    }
    teardown(closed);
    connection = undefined;
    closed.router.close();
    closed.session.close();

    error = terminalError(close);
    if (error) {
      status.set({ type: PeerConnectionStatusType.Error, code: error });
      return;
    }

    status.set({ type: PeerConnectionStatusType.Connecting });
    reconnectTimer = setTimeout(
      () => {
        reconnectTimer = undefined;
        if (config) {
          void connect(secret, config.metadata);
        }
      },
      getReconnectDelay(attempt++, random),
    );
  }

  function disconnect() {
    generation++;
    activeSecret = undefined;
    error = undefined;
    attempt = 0;
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;

    const current = connection;
    connection = undefined;
    if (!current) {
      return;
    }
    teardown(current);
    void Promise.race([current.session.sayBye(), delay(PEER_BYE_TIMEOUT_MS)]).finally(() => {
      current.router.close();
      current.relayTransport.close();
      current.session.close();
    });
  }

  function teardown(current: Connection<TMetadata>) {
    for (const subscription of current.subscriptions) {
      subscription.unsubscribe();
    }
    current.subscriptions.length = 0;
    peers.set([]);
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
