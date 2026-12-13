import { browser } from '$app/env';
import { PUBLIC_SYNC_RELAY_URL, PUBLIC_SYNC_STUN_URL } from '$app/env/public';
import { SYNC_BYE_TIMEOUT_MS, SYNC_RECONNECT_MAX_DELAY_MS, SYNC_RECONNECT_MIN_DELAY_MS } from '#lib/configs/client.ts';
import {
  SyncErrorCode,
  SyncStatusType,
  type SyncKeys,
  type SyncPeer,
  type SyncSettings,
  type SyncStatus,
} from '#lib/models/sync.ts';
import syncSettings from '#lib/stores/syncSettings.ts';
import { RelayCloseCode, RelayErrorCode } from '#common/relay/relay.constants.ts';
import { Effect, Exit } from 'effect';
import { Subject, combineLatest, take, type Subscription } from 'rxjs';
import { writable, type Readable } from 'svelte/store';
import {
  createRelayTransport,
  type RelayTransport,
  type RelayTransportClose,
} from '#lib/services/sync/transport/relayTransport.ts';
import { deriveSyncKeys, randomId } from '#lib/services/sync/protocol/syncCrypto.ts';
import { SyncFrameKind, type SyncFrameActivity, type SyncMessage } from '#lib/services/sync/protocol/syncFrames.ts';
import { createSyncSession, type SyncSession } from '#lib/services/sync/protocol/syncSession.ts';
import {
  createSyncTransportRouter,
  type SyncTransportRouter,
} from '#lib/services/sync/transport/syncTransportRouter.ts';
import { createWebRtcTransport, getIceServers } from '#lib/services/sync/transport/webRtcTransport.ts';

export interface SyncClientEnvironment {
  readonly relayUrl: string | undefined;
  readonly settings: Readable<SyncSettings>;
  readonly createWebSocket: (url: string) => WebSocket;
  readonly isVisible: () => boolean;
  readonly isOnline: () => boolean;
  readonly subscribeConditions: (onChange: () => void) => () => void;
  readonly createPeerConnection?: (configuration: RTCConfiguration) => RTCPeerConnection;
  readonly iceServers?: ReadonlyArray<RTCIceServer>;
  readonly random?: () => number;
}

interface Connection {
  readonly transport: RelayTransport;
  readonly router: SyncTransportRouter;
  readonly session: SyncSession;
  readonly subscriptions: Array<Subscription>;
}

export function getReconnectDelay(attempt: number, random: () => number = Math.random) {
  const delay = Math.min(SYNC_RECONNECT_MAX_DELAY_MS, SYNC_RECONNECT_MIN_DELAY_MS * 2 ** attempt);
  return Math.round(delay / 2 + (random() * delay) / 2);
}

function terminalError({ code, error }: RelayTransportClose) {
  if (code === RelayCloseCode.RoomFull || error === RelayErrorCode.RoomFull) {
    return SyncErrorCode.RoomFull;
  }
  if (code === RelayCloseCode.UnsupportedVersion || error === RelayErrorCode.UnsupportedVersion) {
    return SyncErrorCode.UnsupportedVersion;
  }
  return undefined;
}

export function createSyncClient(environment: SyncClientEnvironment) {
  const {
    relayUrl,
    settings: settingsStore,
    createWebSocket,
    isVisible,
    isOnline,
    subscribeConditions,
    createPeerConnection,
    iceServers = [],
  } = environment;
  const random = environment.random ?? Math.random;
  const status = writable<SyncStatus>({ type: SyncStatusType.Disabled });
  const peers = writable<Array<SyncPeer>>([]);
  const messages = new Subject<SyncMessage>();
  const activity = new Subject<SyncFrameActivity>();

  let holders = 0;
  let settings: SyncSettings | undefined;
  let stopListening: Array<() => void> = [];
  let connection: Connection | undefined;
  let activeSecret: string | undefined;
  let generation = 0;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let error: SyncErrorCode | undefined;
  let cachedKeys: { secret: string; keys: SyncKeys } | undefined;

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
      settingsStore.subscribe((value) => {
        settings = value;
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
    settings = undefined;
    disconnect();
    status.set({ type: SyncStatusType.Disabled });
  }

  function update() {
    if (holders === 0 || !relayUrl) {
      return;
    }

    const secret = settings?.secret;
    if (!secret) {
      disconnect();
      status.set({ type: SyncStatusType.Disabled });
      return;
    }
    if (!isOnline() || !isVisible()) {
      disconnect();
      status.set({ type: SyncStatusType.Offline });
      return;
    }

    if (activeSecret === secret) {
      if (error) {
        status.set({ type: SyncStatusType.Error, code: error });
      } else {
        connection?.session.setDeviceName(settings?.deviceName ?? '');
      }
      return;
    }

    disconnect();
    activeSecret = secret;
    void connect(secret);
  }

  async function connect(secret: string) {
    const currentGeneration = ++generation;
    status.set({ type: SyncStatusType.Connecting });

    const keys = await getKeys(secret);
    if (currentGeneration !== generation || !relayUrl) {
      return;
    }
    if (!keys) {
      status.set({ type: SyncStatusType.Disabled });
      return;
    }

    const peerId = randomId();
    const transport = createRelayTransport({ url: relayUrl, roomId: keys.roomId, peerId, createWebSocket });
    const direct = createPeerConnection
      ? createWebRtcTransport({
          iceServers,
          createPeerConnection,
          sendSignal: (to, signal) => session.send(to, SyncFrameKind.Signal, signal),
        })
      : undefined;
    const router = createSyncTransportRouter({ peerId, relay: transport, direct });
    const session = createSyncSession({
      transport: router,
      relayPeers: transport.onPeers,
      keys,
      peerId,
      deviceName: settings?.deviceName ?? '',
    });
    const current: Connection = { transport, router, session, subscriptions: [] };
    connection = current;
    current.subscriptions.push(
      transport.onPeers.pipe(take(1)).subscribe(() => {
        attempt = 0;
        status.set({ type: SyncStatusType.Connected });
      }),
      session.peers.subscribe((list) => router.setPeers(list.map((peer) => peer.peerId))),
      combineLatest([session.peers, router.transports]).subscribe(([list, transports]) =>
        peers.set(list.map((peer) => ({ ...peer, transport: transports.get(peer.peerId) ?? peer.transport }))),
      ),
      session.messages.subscribe((message) => {
        if (message.kind === SyncFrameKind.Signal) {
          router.handleSignal(message.from, message.body);
        } else {
          messages.next(message);
        }
      }),
      session.activity.subscribe((event) => activity.next(event)),
      transport.onClose.subscribe((close) => handleClose(current, secret, close)),
    );
  }

  async function getKeys(secret: string) {
    if (cachedKeys?.secret === secret) {
      return cachedKeys.keys;
    }
    const exit = await Effect.runPromiseExit(deriveSyncKeys(secret));
    if (Exit.isFailure(exit)) {
      return undefined;
    }
    cachedKeys = { secret, keys: exit.value };
    return exit.value;
  }

  function handleClose(closed: Connection, secret: string, close: RelayTransportClose) {
    if (connection !== closed) {
      return;
    }
    teardown(closed);
    connection = undefined;
    closed.router.close();
    closed.session.dispose();

    error = terminalError(close);
    if (error) {
      status.set({ type: SyncStatusType.Error, code: error });
      return;
    }

    status.set({ type: SyncStatusType.Connecting });
    reconnectTimer = setTimeout(
      () => {
        reconnectTimer = undefined;
        void connect(secret);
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
    void Promise.race([current.session.sayBye(), delay(SYNC_BYE_TIMEOUT_MS)]).finally(() => {
      current.router.close();
      current.transport.close();
      current.session.dispose();
    });
  }

  function teardown(current: Connection) {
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
    status: { subscribe: status.subscribe } satisfies Readable<SyncStatus>,
    peers: { subscribe: peers.subscribe } satisfies Readable<Array<SyncPeer>>,
    messages: messages.asObservable(),
    activity: activity.asObservable(),
  };
}

export type SyncClient = ReturnType<typeof createSyncClient>;

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function createBrowserEnvironment(): SyncClientEnvironment {
  return {
    relayUrl: browser ? PUBLIC_SYNC_RELAY_URL : undefined,
    settings: syncSettings,
    createWebSocket: (url) => new WebSocket(url),
    isVisible: () => document.visibilityState === 'visible',
    isOnline: () => navigator.onLine,
    createPeerConnection:
      typeof RTCPeerConnection === 'function' ? (configuration) => new RTCPeerConnection(configuration) : undefined,
    iceServers: getIceServers(browser ? PUBLIC_SYNC_STUN_URL : undefined),
    subscribeConditions: (onChange) => {
      document.addEventListener('visibilitychange', onChange);
      window.addEventListener('online', onChange);
      window.addEventListener('offline', onChange);
      return () => {
        document.removeEventListener('visibilitychange', onChange);
        window.removeEventListener('online', onChange);
        window.removeEventListener('offline', onChange);
      };
    },
  };
}

const syncClient = createSyncClient(createBrowserEnvironment());

export default syncClient;
