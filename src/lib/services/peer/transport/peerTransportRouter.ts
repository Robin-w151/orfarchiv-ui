import { PEER_WEBRTC_CONNECT_TIMEOUT_MS, PEER_WEBRTC_DISCONNECT_GRACE_MS } from '#lib/configs/client.ts';
import { PeerTransportType } from '#lib/models/peer.ts';
import { BehaviorSubject, EMPTY, merge } from 'rxjs';
import type { PeerTransport } from '#lib/services/peer/transport/peerTransport.ts';
import {
  WebRtcEventType,
  decodeSignal,
  type WebRtcEvent,
  type WebRtcTransport,
} from '#lib/services/peer/transport/webRtcTransport.ts';

export interface PeerTransportRouterOptions {
  readonly peerId: string;
  readonly relay: PeerTransport;
  readonly direct?: WebRtcTransport;
  readonly connectTimeoutMs?: number;
  readonly disconnectGraceMs?: number;
}

const RouteState = {
  Connecting: 'Connecting',
  Direct: 'Direct',
  Relay: 'Relay',
} as const;
type RouteState = (typeof RouteState)[keyof typeof RouteState];

interface Route {
  state: RouteState;
  connectTimer?: ReturnType<typeof setTimeout>;
  graceTimer?: ReturnType<typeof setTimeout>;
}

export function createPeerTransportRouter({
  peerId,
  relay,
  direct,
  connectTimeoutMs = PEER_WEBRTC_CONNECT_TIMEOUT_MS,
  disconnectGraceMs = PEER_WEBRTC_DISCONNECT_GRACE_MS,
}: PeerTransportRouterOptions) {
  const knownPeers = new Set<string>();
  const routes = new Map<string, Route>();
  const transports$ = new BehaviorSubject<ReadonlyMap<string, PeerTransportType>>(new Map());
  const subscription = direct?.events.subscribe(handleDirectEvent);
  let closed = false;

  function isInitiator(remotePeerId: string) {
    // Both peers compare the same two ids, so exactly one of them sends the WebRTC offer.
    return peerId < remotePeerId;
  }

  function setPeers(peerIds: Iterable<string>) {
    if (closed) {
      return;
    }
    const next = new Set(peerIds);
    for (const id of [...knownPeers]) {
      if (!next.has(id)) {
        knownPeers.delete(id);
        dropRoute(id);
      }
    }
    for (const id of next) {
      if (!knownPeers.has(id)) {
        knownPeers.add(id);
        if (isInitiator(id)) {
          startRoute(id, true);
        }
      }
    }
    publish();
  }

  function handleSignal(from: string, body: unknown) {
    if (closed || !direct || !knownPeers.has(from)) {
      return;
    }
    const signal = decodeSignal(body);
    if (!signal) {
      return;
    }
    if (!routes.has(from) && !isInitiator(from)) {
      startRoute(from, false);
    }
    const state = routes.get(from)?.state;
    if (state === RouteState.Connecting || state === RouteState.Direct) {
      direct.handleSignal(from, signal);
    }
  }

  function startRoute(remotePeerId: string, initiator: boolean) {
    if (!direct || routes.has(remotePeerId)) {
      return;
    }
    const route: Route = { state: RouteState.Connecting };
    routes.set(remotePeerId, route);
    route.connectTimer = setTimeout(() => fallBack(remotePeerId), connectTimeoutMs);
    if (!direct.connect(remotePeerId, initiator)) {
      fallBack(remotePeerId);
    }
  }

  function handleDirectEvent({ peerId: remotePeerId, type }: WebRtcEvent) {
    const route = routes.get(remotePeerId);
    if (closed || !route || route.state === RouteState.Relay) {
      return;
    }
    switch (type) {
      case WebRtcEventType.Open:
        if (route.state === RouteState.Connecting) {
          clearTimers(route);
          route.state = RouteState.Direct;
          publish();
        }
        break;
      case WebRtcEventType.Closed:
        fallBack(remotePeerId);
        break;
      case WebRtcEventType.Interrupted:
        if (route.state === RouteState.Direct && !route.graceTimer) {
          route.graceTimer = setTimeout(() => fallBack(remotePeerId), disconnectGraceMs);
        }
        break;
      case WebRtcEventType.Resumed:
        clearTimeout(route.graceTimer);
        route.graceTimer = undefined;
        break;
    }
  }

  function fallBack(remotePeerId: string) {
    const route = routes.get(remotePeerId);
    if (!route || route.state === RouteState.Relay) {
      return;
    }
    clearTimers(route);
    route.state = RouteState.Relay;
    direct?.disconnect(remotePeerId);
    publish();
  }

  function dropRoute(remotePeerId: string) {
    const route = routes.get(remotePeerId);
    if (!route) {
      return;
    }
    clearTimers(route);
    routes.delete(remotePeerId);
    direct?.disconnect(remotePeerId);
  }

  function clearTimers(route: Route) {
    clearTimeout(route.connectTimer);
    clearTimeout(route.graceTimer);
    route.connectTimer = undefined;
    route.graceTimer = undefined;
  }

  function transportOf(remotePeerId: string) {
    return routes.get(remotePeerId)?.state === RouteState.Direct ? PeerTransportType.Direct : PeerTransportType.Relay;
  }

  function publish() {
    if (!closed) {
      transports$.next(new Map([...knownPeers].map((id) => [id, transportOf(id)])));
    }
  }

  function send(to: string, payload: string) {
    if (direct && transportOf(to) === PeerTransportType.Direct) {
      return direct.send(to, payload);
    }
    return relay.send(to, payload);
  }

  function close() {
    if (closed) {
      return;
    }
    for (const id of [...routes.keys()]) {
      dropRoute(id);
    }
    knownPeers.clear();
    transports$.next(new Map());
    closed = true;
    subscription?.unsubscribe();
    direct?.close();
    transports$.complete();
  }

  return {
    send,
    onFrame: merge(relay.onFrame, direct?.onFrame ?? EMPTY),
    transports: transports$.asObservable(),
    transportOf,
    setPeers,
    handleSignal,
    close,
  };
}

export type PeerTransportRouter = ReturnType<typeof createPeerTransportRouter>;
