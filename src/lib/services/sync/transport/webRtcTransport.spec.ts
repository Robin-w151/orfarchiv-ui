import { SYNC_DATACHANNEL_LABEL } from '#lib/configs/client.ts';
import { describe, expect, it, vi } from 'vitest';
import { FakeNetwork, type FakeDataChannel } from '#lib/services/sync/testing/fakePeerConnection.ts';
import type { SyncTransport, SyncTransportFrame } from '#lib/services/sync/transport/syncTransport.ts';
import {
  WebRtcEventType,
  createWebRtcTransport,
  decodeSignal,
  getIceServers,
  type SyncSignal,
  type WebRtcEvent,
  type WebRtcTransport,
} from '#lib/services/sync/transport/webRtcTransport.ts';

const A = 'AAAAAAAAAAAAAAAAAAAAAA';
const B = 'BBBBBBBBBBBBBBBBBBBBBB';

interface Side {
  transport: WebRtcTransport;
  events: Array<WebRtcEvent>;
  signals: Array<SyncSignal>;
}

function setup({
  network = new FakeNetwork(),
  bufferHighBytes,
  reorderSignals = false,
}: { network?: FakeNetwork; bufferHighBytes?: number; reorderSignals?: boolean } = {}) {
  const sides = new Map<string, Side>();

  function createSide(id: string, other: string) {
    const side: Side = { events: [], signals: [], transport: undefined! };
    side.transport = createWebRtcTransport({
      iceServers: [{ urls: 'stun:stun.test:3478' }],
      createPeerConnection: network.factory(id),
      bufferHighBytes,
      sendSignal: async (to, signal) => {
        expect(to).toBe(other);
        side.signals.push(signal);
        const deliver = () => sides.get(other)?.transport.handleSignal(id, signal);
        if (reorderSignals && signal.description) {
          setTimeout(deliver, 5);
        } else {
          queueMicrotask(deliver);
        }
        return true;
      },
    });
    side.transport.events.subscribe((event) => side.events.push(event));
    sides.set(id, side);
    return side;
  }

  const a = createSide(A, B);
  const b = createSide(B, A);
  return { network, a, b };
}

function collectFrames(transport: SyncTransport) {
  const frames: Array<SyncTransportFrame> = [];
  transport.onFrame.subscribe((frame) => frames.push(frame));
  return frames;
}

function channelOf(network: FakeNetwork, index: number) {
  return network.connections[index].channels[0] as FakeDataChannel;
}

describe('webRtcTransport', () => {
  it('negotiates a data channel and exchanges frames in both directions', async () => {
    const { network, a, b } = setup();
    const framesA = collectFrames(a.transport);
    const framesB = collectFrames(b.transport);

    expect(a.transport.connect(B, true)).toBe(true);
    expect(b.transport.connect(A, false)).toBe(true);

    await vi.waitFor(() => {
      expect(a.events).toContainEqual({ peerId: B, type: WebRtcEventType.Open });
      expect(b.events).toContainEqual({ peerId: A, type: WebRtcEventType.Open });
    });
    expect(network.connections).toHaveLength(2);
    expect(network.connections[0].configuration).toEqual({ iceServers: [{ urls: 'stun:stun.test:3478' }] });
    expect(channelOf(network, 0).label).toBe(SYNC_DATACHANNEL_LABEL);
    expect(channelOf(network, 0).options).toEqual({ ordered: true });

    expect(a.transport.send(B, 'from-a')).toBe(true);
    expect(b.transport.send(A, 'from-b')).toBe(true);

    await vi.waitFor(() => {
      expect(framesB).toEqual([{ from: A, payload: 'from-a' }]);
      expect(framesA).toEqual([{ from: B, payload: 'from-b' }]);
    });
    expect(a.signals.map((signal) => signal.description?.type).filter(Boolean)).toEqual(['offer']);
    expect(b.signals.map((signal) => signal.description?.type).filter(Boolean)).toEqual(['answer']);
  });

  it('buffers candidates that arrive before the description', async () => {
    const { network, a, b } = setup({ reorderSignals: true });

    a.transport.connect(B, true);
    b.transport.connect(A, false);

    await vi.waitFor(() => expect(a.events).toContainEqual({ peerId: B, type: WebRtcEventType.Open }));
    expect(network.connections[1].addedCandidates).toHaveLength(1);
  });

  it('refuses to send before the channel is open or to unknown peers', () => {
    const { a } = setup();

    a.transport.connect(B, true);

    expect(a.transport.send(B, 'early')).toBe(false);
    expect(a.transport.send('unknown', 'payload')).toBe(false);
  });

  it('waits while the buffered amount is above the threshold', async () => {
    const chunk = 'x'.repeat(40);
    const { network, a, b } = setup({ bufferHighBytes: 100 });
    const received = collectFrames(b.transport);
    a.transport.connect(B, true);
    b.transport.connect(A, false);
    await vi.waitFor(() => expect(a.events).toContainEqual({ peerId: B, type: WebRtcEventType.Open }));
    const channel = channelOf(network, 0);
    channel.autoDrain = false;

    for (let index = 0; index < 10; index++) {
      expect(a.transport.send(B, `${index}${chunk}`)).toBe(true);
    }
    expect(channel.sent).toHaveLength(3);
    expect(channel.bufferedAmountLowThreshold).toBe(100);

    while (channel.sent.length < 10 || channel.bufferedAmount > 0) {
      channel.drain(1);
    }

    expect(channel.maxBufferedAmount).toBeLessThanOrEqual(100 + chunk.length + 1);
    await vi.waitFor(() => expect(received).toHaveLength(10));
    expect(received.map((frame) => frame.payload[0])).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
  });

  it('emits closed when the channel closes and forgets the peer', async () => {
    const { network, a, b } = setup();
    a.transport.connect(B, true);
    b.transport.connect(A, false);
    await vi.waitFor(() => expect(b.events).toContainEqual({ peerId: A, type: WebRtcEventType.Open }));

    channelOf(network, 0).close();

    await vi.waitFor(() => {
      expect(a.events).toContainEqual({ peerId: B, type: WebRtcEventType.Closed });
      expect(b.events).toContainEqual({ peerId: A, type: WebRtcEventType.Closed });
    });
    expect(a.transport.send(B, 'late')).toBe(false);
    expect(network.connections.every((connection) => connection.closed)).toBe(true);
  });

  it.each([
    ['disconnected', WebRtcEventType.Interrupted],
    ['connected', WebRtcEventType.Resumed],
    ['failed', WebRtcEventType.Closed],
  ] as const)('maps connection state %s to %s', (state, type) => {
    const { network, a } = setup();
    a.transport.connect(B, true);

    network.connections[0].setConnectionState(state);

    expect(a.events).toEqual([{ peerId: B, type }]);
  });

  it('returns false when the peer connection cannot be created', () => {
    const transport = createWebRtcTransport({
      iceServers: [],
      createPeerConnection: () => {
        throw new Error('WebRTC disabled');
      },
      sendSignal: async () => true,
    });

    expect(transport.connect(B, true)).toBe(false);
  });

  it('ignores descriptions of the wrong type', async () => {
    const { network, a } = setup();
    a.transport.connect(B, true);

    a.transport.handleSignal(B, { description: { type: 'offer', sdp: 'v=0' } });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(network.connections[0].remoteDescription).toBeNull();
  });

  it('closes all peer connections without emitting events', async () => {
    const { network, a } = setup({ network: new FakeNetwork({ connects: false }) });
    a.transport.connect(B, true);
    a.transport.connect('CCCCCCCCCCCCCCCCCCCCCC', true);

    a.transport.close();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(network.connections.every((connection) => connection.closed)).toBe(true);
    expect(a.events).toEqual([]);
    expect(a.transport.connect(B, true)).toBe(false);
  });
});

describe('decodeSignal', () => {
  it.each([
    [{ description: { type: 'offer', sdp: 'v=0' } }],
    [{ description: { type: 'answer', sdp: 'v=0' } }],
    [{ candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } }],
    [{ candidate: { candidate: '', sdpMid: null, sdpMLineIndex: null, usernameFragment: null } }],
    [{}],
  ])('accepts %j', (signal) => {
    expect(decodeSignal(signal)).toEqual(signal);
  });

  it.each([
    [null],
    ['offer'],
    [{ description: { type: 'rollback', sdp: '' } }],
    [{ description: { type: 'offer' } }],
    [{ candidate: { sdpMid: '0' } }],
    [{ candidate: { candidate: 'x', sdpMLineIndex: -1 } }],
  ])('rejects %j', (signal) => {
    expect(decodeSignal(signal)).toBeUndefined();
  });
});

describe('getIceServers', () => {
  it.each([
    [undefined, []],
    ['stun:relay.orfarchiv.news:3478', [{ urls: 'stun:relay.orfarchiv.news:3478' }]],
  ])('maps %s to %j', (url, expected) => {
    expect(getIceServers(url)).toEqual(expected);
  });
});
