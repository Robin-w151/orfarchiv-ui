import type { PeerKeys, PeerTransportType } from '#lib/models/peer.ts';
import { Effect } from 'effect';
import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { derivePeerKeys } from '#lib/services/peer/protocol/peerCrypto.ts';
import { createPeerSession } from '#lib/services/peer/protocol/peerSession.ts';
import { createPeerTransportRouter } from '#lib/services/peer/transport/peerTransportRouter.ts';
import type { PeerTransportFrame } from '#lib/services/peer/transport/peerTransport.ts';
import {
  WebRtcEventType,
  type PeerSignal,
  type WebRtcEvent,
  type WebRtcTransport,
} from '#lib/services/peer/transport/webRtcTransport.ts';

const LOW = 'AAAAAAAAAAAAAAAAAAAAAA';
const HIGH = 'BBBBBBBBBBBBBBBBBBBBBB';
const OFFER = { description: { type: 'offer', sdp: 'v=0' } } satisfies PeerSignal;

function createFakeRelay() {
  const frames = new Subject<PeerTransportFrame>();
  const sent: Array<{ to: string; payload: string }> = [];
  return {
    sent,
    frames,
    send: (to: string, payload: string) => {
      sent.push({ to, payload });
      return true;
    },
    onFrame: frames.asObservable(),
  };
}

function createFakeDirect() {
  const events = new Subject<WebRtcEvent>();
  const frames = new Subject<PeerTransportFrame>();
  const state = {
    connectResult: true,
    connects: [] as Array<{ peerId: string; initiator: boolean }>,
    signals: [] as Array<{ from: string; signal: PeerSignal }>,
    disconnects: [] as Array<string>,
    sent: [] as Array<{ to: string; payload: string }>,
    closed: false,
  };
  const transport: WebRtcTransport = {
    send: (to, payload) => {
      state.sent.push({ to, payload });
      return true;
    },
    onFrame: frames.asObservable(),
    events: events.asObservable(),
    connect: (peerId, initiator) => {
      state.connects.push({ peerId, initiator });
      return state.connectResult;
    },
    handleSignal: (from, signal) => {
      state.signals.push({ from, signal });
    },
    disconnect: (peerId) => {
      state.disconnects.push(peerId);
    },
    close: () => {
      state.closed = true;
    },
  };
  return Object.assign(state, { events, frames, transport });
}

function setup(peerId = LOW, { withDirect = true } = {}) {
  const relay = createFakeRelay();
  const direct = createFakeDirect();
  const router = createPeerTransportRouter({
    peerId,
    relay,
    direct: withDirect ? direct.transport : undefined,
    connectTimeoutMs: 5_000,
    disconnectGraceMs: 3_000,
  });
  let transports: ReadonlyMap<string, PeerTransportType> = new Map();
  router.transports.subscribe((value) => (transports = value));
  return { relay, direct, router, transports: () => Object.fromEntries(transports) };
}

type Step =
  | typeof WebRtcEventType.Open
  | typeof WebRtcEventType.Closed
  | typeof WebRtcEventType.Interrupted
  | typeof WebRtcEventType.Resumed
  | number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('syncTransportRouter state machine', () => {
  it.each<[string, Array<Step>, PeerTransportType, boolean]>([
    ['stays on relay while connecting', [], 'Relay', false],
    ['keeps connecting just before the timeout', [4_999], 'Relay', false],
    ['switches to direct when the channel opens', ['Open'], 'Direct', false],
    ['switches to direct when the channel opens just before the timeout', [4_999, 'Open'], 'Direct', false],
    ['gives up after the connect timeout', [5_000], 'Relay', true],
    ['ignores a channel that opens after the timeout', [5_000, 'Open'], 'Relay', true],
    ['keeps direct after the connect timeout has passed', ['Open', 10_000], 'Direct', false],
    ['falls back when the channel closes', ['Open', 'Closed'], 'Relay', true],
    ['falls back when the channel closes before opening', ['Closed'], 'Relay', true],
    ['does not reopen after a fallback', ['Open', 'Closed', 'Open'], 'Relay', true],
    ['keeps direct during a short interruption', ['Open', 'Interrupted', 2_999], 'Direct', false],
    ['falls back after a long interruption', ['Open', 'Interrupted', 3_000], 'Relay', true],
    ['keeps direct when the connection resumes', ['Open', 'Interrupted', 2_000, 'Resumed', 5_000], 'Direct', false],
    [
      'restarts the grace period after a resume',
      ['Open', 'Interrupted', 2_000, 'Resumed', 'Interrupted', 2_999],
      'Direct',
      false,
    ],
    ['ignores interruptions while connecting', ['Interrupted', 3_000, 'Open'], 'Direct', false],
  ])('%s', async (_label, steps, expected, disconnected) => {
    const { direct, router, transports } = setup();
    router.setPeers([HIGH]);

    for (const step of steps) {
      if (typeof step === 'number') {
        await vi.advanceTimersByTimeAsync(step);
      } else {
        direct.events.next({ peerId: HIGH, type: step });
      }
    }

    expect(transports()).toEqual({ [HIGH]: expected });
    expect(router.transportOf(HIGH)).toBe(expected);
    expect(direct.connects).toEqual([{ peerId: HIGH, initiator: true }]);
    expect(direct.disconnects).toEqual(disconnected ? [HIGH] : []);
  });
});

describe('syncTransportRouter', () => {
  it('lets only the peer with the smaller ID initiate', () => {
    const low = setup(LOW);
    const high = setup(HIGH);

    low.router.setPeers([HIGH]);
    high.router.setPeers([LOW]);

    expect(low.direct.connects).toEqual([{ peerId: HIGH, initiator: true }]);
    expect(high.direct.connects).toEqual([]);

    high.router.handleSignal(LOW, OFFER);
    high.router.handleSignal(LOW, OFFER);

    expect(high.direct.connects).toEqual([{ peerId: LOW, initiator: false }]);
    expect(high.direct.signals).toEqual([
      { from: LOW, signal: OFFER },
      { from: LOW, signal: OFFER },
    ]);
  });

  it('starts the connect timeout for the answering peer on the first signal', async () => {
    const { direct, router, transports } = setup(HIGH);
    router.setPeers([LOW]);
    await vi.advanceTimersByTimeAsync(10_000);
    router.handleSignal(LOW, OFFER);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(direct.disconnects).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(direct.disconnects).toEqual([LOW]);
    expect(transports()).toEqual({ [LOW]: 'Relay' });
  });

  it.each([
    ['an unknown peer', 'CCCCCCCCCCCCCCCCCCCCCC', OFFER],
    ['an invalid signal', LOW, { description: { type: 'rollback' } }],
  ])('ignores signals from %s', (_label, from, signal) => {
    const { direct, router } = setup(HIGH);
    router.setPeers([LOW]);

    router.handleSignal(from, signal);

    expect(direct.connects).toEqual([]);
    expect(direct.signals).toEqual([]);
  });

  it('ignores signals after falling back', async () => {
    const { direct, router } = setup(LOW);
    router.setPeers([HIGH]);
    await vi.advanceTimersByTimeAsync(5_000);

    router.handleSignal(HIGH, { description: { type: 'answer', sdp: 'v=0' } });

    expect(direct.signals).toEqual([]);
    expect(direct.connects).toHaveLength(1);
  });

  it('falls back at once when the connection cannot be created', () => {
    const { direct, router, transports } = setup(LOW);
    direct.connectResult = false;

    router.setPeers([HIGH]);

    expect(transports()).toEqual({ [HIGH]: 'Relay' });
    expect(direct.disconnects).toEqual([HIGH]);
  });

  it('routes sends by the current transport', async () => {
    const { relay, direct, router } = setup(LOW);
    router.setPeers([HIGH]);

    router.send(HIGH, 'before');
    direct.events.next({ peerId: HIGH, type: 'Open' });
    router.send(HIGH, 'during');
    direct.events.next({ peerId: HIGH, type: 'Closed' });
    router.send(HIGH, 'after');

    expect(relay.sent.map(({ payload }) => payload)).toEqual(['before', 'after']);
    expect(direct.sent.map(({ payload }) => payload)).toEqual(['during']);
  });

  it('merges frames from both transports', () => {
    const { relay, direct, router } = setup(LOW);
    const frames: Array<PeerTransportFrame> = [];
    router.onFrame.subscribe((frame) => frames.push(frame));

    relay.frames.next({ from: HIGH, payload: 'Relay' });
    direct.frames.next({ from: HIGH, payload: 'Direct' });

    expect(frames).toEqual([
      { from: HIGH, payload: 'Relay' },
      { from: HIGH, payload: 'Direct' },
    ]);
  });

  it('closes the connection of a peer that leaves and connects again when it returns', async () => {
    const { direct, router, transports } = setup(LOW);
    router.setPeers([HIGH]);
    direct.events.next({ peerId: HIGH, type: 'Open' });

    router.setPeers([]);
    expect(direct.disconnects).toEqual([HIGH]);
    expect(transports()).toEqual({});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(direct.disconnects).toEqual([HIGH]);

    router.setPeers([HIGH]);
    expect(direct.connects).toHaveLength(2);
  });

  it('uses the relay only without a direct transport', async () => {
    const { relay, router, transports } = setup(LOW, { withDirect: false });
    router.setPeers([HIGH]);
    router.handleSignal(HIGH, OFFER);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(router.send(HIGH, 'payload')).toBe(true);
    expect(relay.sent).toEqual([{ to: HIGH, payload: 'payload' }]);
    expect(transports()).toEqual({ [HIGH]: 'Relay' });
  });

  it('closes all connections and timers on close', async () => {
    const { direct, router, transports } = setup(LOW);
    router.setPeers([HIGH, 'CCCCCCCCCCCCCCCCCCCCCC']);

    router.close();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(direct.closed).toBe(true);
    expect(direct.disconnects.sort()).toEqual([HIGH, 'CCCCCCCCCCCCCCCCCCCCCC']);
    expect(transports()).toEqual({});
  });
});

describe('syncTransportRouter with a session', () => {
  let keys: PeerKeys;

  beforeAll(async () => {
    vi.useRealTimers();
    keys = await Effect.runPromise(derivePeerKeys('3f2504e0-4f89-41d3-9a0c-0305e82c3301', 'test'));
  });

  it('sends every chunk of a message over the same transport when the route switches mid-send', async () => {
    vi.useRealTimers();
    const { relay, direct, router } = setup(LOW);
    const session = createPeerSession({
      transport: router,
      relayPeers: new BehaviorSubject<ReadonlyArray<string>>([]),
      keys,
      peerId: LOW,
      metadata: 'A',
      decodeMetadata: (value) => value,
    });
    router.setPeers([HIGH]);

    const sending = session.send(HIGH, 'ping', 'x'.repeat(100_000));
    direct.events.next({ peerId: HIGH, type: 'Open' });
    await sending;

    expect(relay.sent).toHaveLength(0);
    expect(direct.sent).toHaveLength(7);
    session.close();
    router.close();
  });

  it('keeps a message on the relay when the route switches after it was sent', async () => {
    vi.useRealTimers();
    const { relay, direct, router } = setup(LOW);
    const session = createPeerSession({
      transport: router,
      relayPeers: new BehaviorSubject<ReadonlyArray<string>>([]),
      keys,
      peerId: LOW,
      metadata: 'A',
      decodeMetadata: (value) => value,
    });
    router.setPeers([HIGH]);

    await session.send(HIGH, 'ping', 'x'.repeat(100_000));
    direct.events.next({ peerId: HIGH, type: 'Open' });

    expect(relay.sent).toHaveLength(7);
    expect(direct.sent).toHaveLength(0);
    session.close();
    router.close();
  });
});
