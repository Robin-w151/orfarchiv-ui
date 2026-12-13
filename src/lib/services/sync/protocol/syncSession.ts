import { SyncTransportType, type SyncKeys, type SyncPeer } from '#lib/models/sync.ts';
import { Effect, Exit, Schema } from 'effect';
import { BehaviorSubject, Subject, concatMap, map, merge, type Observable } from 'rxjs';
import {
  SyncFrameKind,
  SyncHelloBody,
  createFrameReassembler,
  createHelloBody,
  decodeFrame,
  encodeFrame,
  toFrames,
  type SyncFrameActivity,
  type SyncMessage,
} from '#lib/services/sync/protocol/syncFrames.ts';
import type { SyncTransport, SyncTransportFrame } from '#lib/services/sync/transport/syncTransport.ts';

export interface SyncSessionOptions {
  readonly transport: SyncTransport;
  readonly relayPeers: Observable<ReadonlyArray<string>>;
  readonly keys: SyncKeys;
  readonly peerId: string;
  readonly deviceName: string;
  readonly now?: () => number;
}

type SessionEvent =
  | { readonly type: 'peers'; readonly peers: ReadonlyArray<string> }
  | { readonly type: 'frame'; readonly frame: SyncTransportFrame };

const isHelloBody = Schema.is(SyncHelloBody);

export function sortPeers(peers: Iterable<SyncPeer>) {
  return [...peers].sort(
    (a, b) =>
      a.deviceName.localeCompare(b.deviceName, 'de') || (a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0),
  );
}

export function createSyncSession({
  transport,
  relayPeers,
  keys,
  peerId,
  deviceName: initialDeviceName,
  now = Date.now,
}: SyncSessionOptions) {
  const peers$ = new BehaviorSubject<Array<SyncPeer>>([]);
  const messages$ = new Subject<SyncMessage>();
  const activity$ = new Subject<SyncFrameActivity>();
  const reassembler = createFrameReassembler();
  const knownRelayPeers = new Set<string>();
  const greeted = new Set<string>();
  const peers = new Map<string, SyncPeer>();
  let deviceName = initialDeviceName;
  let disposed = false;

  const subscription = merge(
    relayPeers.pipe(map((list): SessionEvent => ({ type: 'peers', peers: list }))),
    transport.onFrame.pipe(map((frame): SessionEvent => ({ type: 'frame', frame }))),
  )
    .pipe(concatMap((event) => handleEvent(event)))
    .subscribe();

  async function handleEvent(event: SessionEvent) {
    if (disposed) {
      return;
    }
    try {
      if (event.type === 'peers') {
        handlePeers(event.peers);
      } else {
        await handleFrame(event.frame);
      }
    } catch {
      return;
    }
  }

  function handlePeers(list: ReadonlyArray<string>) {
    const next = new Set(list.filter((id) => id !== peerId));
    for (const id of knownRelayPeers) {
      if (!next.has(id)) {
        forgetPeer(id);
      }
    }
    knownRelayPeers.clear();
    for (const id of next) {
      knownRelayPeers.add(id);
      if (!greeted.has(id)) {
        greet(id);
      }
    }
    publishPeers();
  }

  async function handleFrame({ from, payload }: SyncTransportFrame) {
    const exit = await Effect.runPromiseExit(decodeFrame(keys, payload, from, peerId));
    if (disposed || Exit.isFailure(exit)) {
      return;
    }

    if (peers.has(from)) {
      activity$.next({ from, kind: exit.value.kind });
    }

    const message = reassembler.push(from, exit.value);
    if (!message) {
      return;
    }

    switch (message.kind) {
      case SyncFrameKind.Hello:
        handleHello(from, message.body);
        break;
      case SyncFrameKind.Bye:
        peers.delete(from);
        reassembler.dropPeer(from);
        publishPeers();
        break;
      default:
        if (peers.has(from)) {
          messages$.next(message);
        }
    }
  }

  function handleHello(from: string, body: unknown) {
    if (!isHelloBody(body)) {
      return;
    }
    const existing = peers.get(from);
    peers.set(from, {
      peerId: from,
      deviceName: body.deviceName,
      transport: existing?.transport ?? SyncTransportType.Relay,
      connectedSince: existing?.connectedSince ?? now(),
    });
    if (!greeted.has(from)) {
      greet(from);
    }
    publishPeers();
  }

  function forgetPeer(id: string) {
    greeted.delete(id);
    peers.delete(id);
    reassembler.dropPeer(id);
  }

  function greet(id: string) {
    greeted.add(id);
    void send(id, SyncFrameKind.Hello, createHelloBody(deviceName));
  }

  function publishPeers() {
    if (!disposed) {
      peers$.next(sortPeers(peers.values()));
    }
  }

  async function send(to: string, kind: string, body: unknown) {
    if (disposed) {
      return false;
    }
    const payloads = await Promise.all(
      toFrames(kind, body).map((frame) => Effect.runPromise(encodeFrame(keys, frame, peerId, to))),
    );
    return !disposed && payloads.every((payload) => transport.send(to, payload));
  }

  function setDeviceName(name: string) {
    if (name === deviceName) {
      return;
    }
    deviceName = name;
    for (const id of greeted) {
      void send(id, SyncFrameKind.Hello, createHelloBody(deviceName));
    }
  }

  async function sayBye() {
    await Promise.all([...greeted].map((id) => send(id, SyncFrameKind.Bye, null)));
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    subscription.unsubscribe();
    reassembler.clear();
    peers.clear();
    greeted.clear();
    knownRelayPeers.clear();
    peers$.next([]);
    peers$.complete();
    messages$.complete();
    activity$.complete();
  }

  return {
    peers: peers$.asObservable(),
    messages: messages$.asObservable(),
    activity: activity$.asObservable(),
    send,
    setDeviceName,
    sayBye,
    dispose,
  };
}

export type SyncSession = ReturnType<typeof createSyncSession>;
