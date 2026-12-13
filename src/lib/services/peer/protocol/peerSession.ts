import { PeerTransportType, type Peer, type PeerKeys } from '#lib/models/peer.ts';
import { Effect, Exit, Schema } from 'effect';
import { BehaviorSubject, Subject, concatMap, map, merge, type Observable } from 'rxjs';
import {
  PeerFrameKind,
  PeerHelloBody,
  createFrameReassembler,
  createHelloBody,
  decodeFrame,
  encodeFrame,
  toFrames,
  type PeerFrameActivity,
  type PeerMessage,
} from '#lib/services/peer/protocol/peerFrames.ts';
import type { PeerTransport, PeerTransportFrame } from '#lib/services/peer/transport/peerTransport.ts';

export interface PeerSessionOptions<TMetadata> {
  readonly transport: PeerTransport;
  readonly relayPeers: Observable<ReadonlyArray<string>>;
  readonly keys: PeerKeys;
  readonly peerId: string;
  readonly metadata: TMetadata;
  readonly decodeMetadata: (value: unknown) => TMetadata | undefined;
  readonly now?: () => number;
}

const isHelloBody = Schema.is(PeerHelloBody);

export function comparePeerIds(a: string, b: string) {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

export function createPeerSession<TMetadata>({
  transport,
  relayPeers,
  keys,
  peerId,
  metadata: initialMetadata,
  decodeMetadata,
  now = Date.now,
}: PeerSessionOptions<TMetadata>) {
  const peers$ = new BehaviorSubject<Array<Peer<TMetadata>>>([]);
  const messages$ = new Subject<PeerMessage>();
  const activity$ = new Subject<PeerFrameActivity>();
  const reassembler = createFrameReassembler();
  const knownRelayPeers = new Set<string>();
  const greeted = new Set<string>();
  const peers = new Map<string, Peer<TMetadata>>();
  let metadata = initialMetadata;
  let closed = false;

  const subscription = merge(
    relayPeers.pipe(map((list) => () => handlePeers(list))),
    transport.onFrame.pipe(map((frame) => () => handleFrame(frame))),
  )
    .pipe(concatMap((task) => runTask(task)))
    .subscribe();

  async function runTask(task: () => void | Promise<void>) {
    if (closed) {
      return;
    }
    try {
      await task();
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

  async function handleFrame({ from, payload }: PeerTransportFrame) {
    const exit = await Effect.runPromiseExit(decodeFrame(keys, payload, from, peerId));
    if (closed || Exit.isFailure(exit)) {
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
      case PeerFrameKind.Hello:
        handleHello(from, message.body);
        break;
      case PeerFrameKind.Bye:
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
    if (!knownRelayPeers.has(from)) {
      return;
    }
    const remoteMetadata = isHelloBody(body) ? decodeMetadata(body.metadata) : undefined;
    if (remoteMetadata === undefined) {
      return;
    }
    const existing = peers.get(from);
    peers.set(from, {
      peerId: from,
      metadata: remoteMetadata,
      transport: existing?.transport ?? PeerTransportType.Relay,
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
    void send(id, PeerFrameKind.Hello, createHelloBody(metadata));
  }

  function publishPeers() {
    if (!closed) {
      peers$.next([...peers.values()].toSorted((a, b) => comparePeerIds(a.peerId, b.peerId)));
    }
  }

  async function send(to: string, kind: string, body: unknown) {
    if (closed) {
      return false;
    }
    const payloads = await Promise.all(
      toFrames(kind, body).map((frame) => Effect.runPromise(encodeFrame(keys, frame, peerId, to))),
    );
    return !closed && payloads.every((payload) => transport.send(to, payload));
  }

  function setMetadata(next: TMetadata) {
    if (JSON.stringify(next) === JSON.stringify(metadata)) {
      return;
    }
    metadata = next;
    for (const id of greeted) {
      void send(id, PeerFrameKind.Hello, createHelloBody(metadata));
    }
  }

  async function sayBye() {
    await Promise.all([...greeted].map((id) => send(id, PeerFrameKind.Bye, null)));
  }

  function close() {
    if (closed) {
      return;
    }
    closed = true;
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
    setMetadata,
    sayBye,
    close,
  };
}

export type PeerSession<TMetadata> = ReturnType<typeof createPeerSession<TMetadata>>;
