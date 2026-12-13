import { RELAY_MAX_MESSAGE_BYTES } from '#common/relay/relay.constants.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket } from '#lib/services/sync/testing/fakeSocket.ts';
import { createRelayTransport, type RelayTransportClose } from '#lib/services/sync/transport/relayTransport.ts';

const ROOM = 'a'.repeat(64);
const PEER = 'AAAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB';

function setup(sendRatePerSecond?: number) {
  const socket = new FakeSocket();
  const transport = createRelayTransport({
    url: 'ws://relay.test/ws',
    roomId: ROOM,
    peerId: PEER,
    createWebSocket: () => socket as unknown as WebSocket,
    sendRatePerSecond,
  });
  return { socket, transport };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('relayTransport', () => {
  it('joins the room once the socket is open', () => {
    const { socket } = setup();

    socket.open();

    expect(socket.sent.map((data) => JSON.parse(data))).toEqual([
      { type: 'join', room: ROOM, peerId: PEER, version: 1 },
    ]);
  });

  it('emits peers without itself and forwarded frames, and ignores invalid messages', () => {
    const { socket, transport } = setup();
    const peers: Array<ReadonlyArray<string>> = [];
    const frames: Array<unknown> = [];
    transport.onPeers.subscribe((list) => peers.push(list));
    transport.onFrame.subscribe((frame) => frames.push(frame));
    socket.open();

    socket.receive(JSON.stringify({ type: 'peers', peers: [PEER, OTHER] }));
    socket.receive(JSON.stringify({ type: 'message', from: OTHER, payload: 'abc' }));
    socket.receive(JSON.stringify({ type: 'message', from: 'x', payload: 'abc' }));
    socket.dispatchEvent(Object.assign(new Event('message'), { data: '{' }));

    expect(peers).toEqual([[OTHER]]);
    expect(frames).toEqual([{ from: OTHER, payload: 'abc' }]);
  });

  it('reports the close code with the last relay error', () => {
    const { socket, transport } = setup();
    const closes: Array<RelayTransportClose> = [];
    transport.onClose.subscribe((close) => closes.push(close));
    socket.open();

    socket.receive(JSON.stringify({ type: 'error', code: 'RoomFull' }));
    socket.serverClose(4001);

    expect(closes).toEqual([{ code: 4001, error: 'RoomFull' }]);
  });

  it('paces sends to stay below the relay rate limit', async () => {
    vi.useFakeTimers();
    const { socket, transport } = setup(10);
    socket.open();
    socket.sent.length = 0;

    for (let i = 0; i < 25; i++) {
      expect(transport.send(OTHER, 'abc')).toBe(true);
    }
    expect(socket.sent).toHaveLength(10);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(socket.sent).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(500);
    expect(socket.sent).toHaveLength(25);
  });

  it('refuses frames larger than the relay limit and sends nothing before the socket is open', () => {
    const { socket, transport } = setup();

    expect(transport.send(OTHER, 'abc')).toBe(false);
    socket.open();
    expect(transport.send(OTHER, 'a'.repeat(RELAY_MAX_MESSAGE_BYTES))).toBe(false);
    expect(socket.sent).toHaveLength(1);
  });

  it('closes the socket with 1000 and completes its streams', () => {
    const { socket, transport } = setup();
    const closes: Array<RelayTransportClose> = [];
    transport.onClose.subscribe((close) => closes.push(close));
    socket.open();

    transport.close();

    expect(socket.closeCode).toBe(1000);
    expect(closes).toEqual([{ code: 1000 }]);
    expect(transport.send(OTHER, 'abc')).toBe(false);
  });
});
