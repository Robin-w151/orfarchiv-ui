import { RelayCloseCode } from '#common/relay/relay.constants.ts';
import { decodeRelayClientMessage, encodeRelayServerMessage, type RelayServerMessage } from '#common/relay/relay.ts';
import type { SyncPeer, SyncSettings } from '#lib/models/sync.ts';
import type { PeerConnectionStatus } from '#lib/models/peer.ts';
import { logger } from '#lib/utils/logger.ts';
import { Result } from 'effect';
import { get, writable } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeNetwork } from '#lib/services/peer/testing/fakePeerConnection.ts';
import { FakeSocket } from '#lib/services/peer/testing/fakeSocket.ts';
import { createSyncClient, sortPeers, type SyncClientEnvironment } from '#lib/services/sync/syncClient.ts';
import type { PeerMessage } from '#lib/services/peer/protocol/peerFrames.ts';

const SECRET = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_SECRET = '9b2c6e1a-7d4f-4a3b-8c5e-1f0a2b3c4d5e';
const RELAY_URL = 'ws://relay.test/ws';

class FakeRelay {
  readonly sockets: Array<FakeSocket> = [];
  readonly rooms = new Map<string, Map<string, FakeSocket>>();
  readonly forwarded: Array<{ from: string; to: string; payload: string }> = [];
  maxPeers = 16;
  running = true;

  createWebSocket = (url: string) => {
    const socket = new FakeSocket({
      url,
      onSend: (socket, data) => this.receive(socket, data),
      onClose: (socket, code) => this.disconnect(socket, code),
    });
    this.sockets.push(socket);
    queueMicrotask(() => {
      if (this.running) {
        socket.open();
      } else {
        socket.serverClose(1006);
      }
    });
    return socket as unknown as WebSocket;
  };

  get openSockets() {
    return this.sockets.filter((socket) => socket.readyState === 1);
  }

  receive(socket: FakeSocket, data: string) {
    const result = decodeRelayClientMessage(data);
    if (Result.isFailure(result)) {
      return;
    }
    const message = result.success;
    if (message.type === 'join') {
      const room = this.rooms.get(message.room) ?? new Map<string, FakeSocket>();
      if (room.size >= this.maxPeers) {
        this.serverSend(socket, { type: 'error', code: 'RoomFull' });
        this.disconnect(socket, RelayCloseCode.RoomFull);
        return;
      }
      socket.peerId = message.peerId;
      socket.room = message.room;
      room.set(message.peerId, socket);
      this.rooms.set(message.room, room);
      this.broadcast(message.room);
    } else {
      this.forwarded.push({ from: socket.peerId!, to: message.to, payload: message.payload });
      const target = socket.room ? this.rooms.get(socket.room)?.get(message.to) : undefined;
      if (target) {
        this.serverSend(target, { type: 'message', from: socket.peerId!, payload: message.payload });
      }
    }
  }

  disconnect(socket: FakeSocket, code: number) {
    const room = socket.room ? this.rooms.get(socket.room) : undefined;
    if (room && socket.peerId && room.get(socket.peerId) === socket) {
      room.delete(socket.peerId);
      this.broadcast(socket.room!);
    }
    queueMicrotask(() => socket.serverClose(code));
  }

  serverSend(socket: FakeSocket, message: RelayServerMessage) {
    queueMicrotask(() => socket.receive(encodeRelayServerMessage(message)));
  }

  broadcast(roomId: string) {
    const room = this.rooms.get(roomId);
    for (const [peerId, socket] of room ?? []) {
      this.serverSend(socket, { type: 'peers', peers: [...room!.keys()].filter((id) => id !== peerId) });
    }
  }

  restart() {
    this.running = false;
    for (const socket of this.openSockets) {
      socket.readyState = 2;
      queueMicrotask(() => socket.serverClose(1006));
    }
    this.rooms.clear();
  }
}

function createDevice(relay: FakeRelay, settings: SyncSettings, options: Partial<SyncClientEnvironment> = {}) {
  const settingsStore = writable(settings);
  const conditions = { visible: true, online: true };
  const listeners = new Set<() => void>();
  const sockets: Array<FakeSocket> = [];
  const client = createSyncClient({
    relayUrl: RELAY_URL,
    settings: settingsStore,
    createWebSocket: (url) => {
      const socket = relay.createWebSocket(url);
      sockets.push(socket as unknown as FakeSocket);
      return socket;
    },
    isVisible: () => conditions.visible,
    isOnline: () => conditions.online,
    subscribeConditions: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    random: () => 0.5,
    ...options,
  });

  function setCondition(name: keyof typeof conditions, value: boolean) {
    conditions[name] = value;
    for (const listener of listeners) {
      listener();
    }
  }

  return {
    client,
    sockets,
    settings: settingsStore,
    setCondition,
    listenerCount: () => listeners.size,
    peers: () => get(client.peers).map((peer: SyncPeer) => peer.deviceName),
    transports: () => get(client.peers).map((peer: SyncPeer) => peer.transport),
    peerIds: () => get(client.peers).map((peer: SyncPeer) => peer.peerId),
    status: () => get(client.status) as PeerConnectionStatus,
  };
}

function waitForClose(socket: FakeSocket) {
  if (socket.readyState === 3) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => socket.addEventListener('close', () => resolve(), { once: true }));
}

async function waitForSockets(relay: FakeRelay, count: number) {
  const deadline = Date.now() + 5_000;
  while (relay.sockets.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(relay.sockets).toHaveLength(count);
}

const SCHEDULING_TOLERANCE_MS = 50;

function expectDelay(elapsedMs: number, delayMs: number) {
  expect(elapsedMs).toBeGreaterThanOrEqual(delayMs);
  expect(elapsedMs).toBeLessThanOrEqual(delayMs + SCHEDULING_TOLERANCE_MS);
}

async function advanceUntilSockets(relay: FakeRelay, count: number, maxMs = 10_000) {
  let elapsedMs = 0;
  while (relay.sockets.length < count && elapsedMs < maxMs) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(1);
    elapsedMs += 1;
  }
  expect(relay.sockets).toHaveLength(count);
  return elapsedMs;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('syncClient', () => {
  it('opens no WebSocket without a holder', async () => {
    const relay = new FakeRelay();
    const device = createDevice(relay, { secret: SECRET, deviceName: 'A' });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(relay.sockets).toHaveLength(0);
    expect(device.status()).toEqual({ type: 'Disabled' });
    expect(device.listenerCount()).toBe(0);
  });

  it('stays disabled without a relay URL', async () => {
    const relay = new FakeRelay();
    const device = createDevice(relay, { secret: SECRET, deviceName: 'A' }, { relayUrl: undefined });

    const release = device.client.acquire();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(relay.sockets).toHaveLength(0);
    expect(device.status()).toEqual({ type: 'Disabled' });
    release();
  });

  it('shows sync as disabled when the keys cannot be derived', async () => {
    const importKey = vi.spyOn(crypto.subtle, 'importKey').mockRejectedValueOnce(new Error('No SubtleCrypto'));
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const release = a.client.acquire();

    await vi.waitFor(() => expect(importKey).toHaveBeenCalled());
    await vi.waitFor(() => expect(a.status()).toEqual({ type: 'Disabled' }));
    expect(relay.sockets).toHaveLength(0);
    expect(warn).toHaveBeenCalled();

    release();
    importKey.mockRestore();
    warn.mockRestore();
  });

  it('stays disabled without a secret and connects once one is set', async () => {
    const relay = new FakeRelay();
    const device = createDevice(relay, { deviceName: 'A' });

    const release = device.client.acquire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(relay.sockets).toHaveLength(0);
    expect(device.status()).toEqual({ type: 'Disabled' });

    device.settings.set({ secret: SECRET, deviceName: 'A' });
    await vi.waitFor(() => expect(device.status()).toEqual({ type: 'Connected' }));
    release();
  });

  it('shows devices with the same secret only', async () => {
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' });
    const c = createDevice(relay, { secret: OTHER_SECRET, deviceName: 'C' });

    const releases = [a.client.acquire(), b.client.acquire(), c.client.acquire()];

    await vi.waitFor(() => {
      expect(a.peers()).toEqual(['B']);
      expect(b.peers()).toEqual(['A']);
      expect(a.status()).toEqual({ type: 'Connected' });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.peers()).toEqual([]);
    expect(a.peers()).toEqual(['B']);
    releases.forEach((release) => release());
  });

  it('keeps the connection while any holder remains and closes after the last release', async () => {
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' });
    const releaseB = b.client.acquire();
    const first = a.client.acquire();
    const second = a.client.acquire();
    await vi.waitFor(() => expect(b.peers()).toEqual(['A']));

    first();
    first();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(relay.sockets).toHaveLength(2);
    expect(b.peers()).toEqual(['A']);

    const [socketA] = a.sockets;
    const closed = waitForClose(socketA);
    const releasedAt = Date.now();
    second();

    await closed;
    expect(Date.now() - releasedAt).toBeLessThan(1_000);
    await vi.waitFor(() => expect(b.peers()).toEqual([]));
    expect(a.status()).toEqual({ type: 'Disabled' });
    expect(a.listenerCount()).toBe(0);
    releaseB();
  });

  it('disconnects while hidden and reconnects with a new peer ID when visible again', async () => {
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' });
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(b.peers()).toEqual(['A']));
    const [firstSocket] = a.sockets;
    const closed = waitForClose(firstSocket);

    a.setCondition('visible', false);

    await closed;
    await vi.waitFor(() => expect(b.peers()).toEqual([]));
    expect(a.status()).toEqual({ type: 'Offline' });
    expect(a.peers()).toEqual([]);

    a.setCondition('visible', true);

    await vi.waitFor(() => {
      expect(b.peers()).toEqual(['A']);
      expect(a.peers()).toEqual(['B']);
    });
    expect(a.sockets).toHaveLength(2);
    expect(b.sockets).toHaveLength(1);
    expect(a.sockets[1].peerId).not.toBe(firstSocket.peerId);
    releases.forEach((release) => release());
  });

  it('disconnects while offline', async () => {
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const release = a.client.acquire();
    await vi.waitFor(() => expect(a.status()).toEqual({ type: 'Connected' }));

    a.setCondition('online', false);

    expect(a.status()).toEqual({ type: 'Offline' });
    await waitForClose(a.sockets[0]);

    a.setCondition('online', true);
    await vi.waitFor(() => expect(a.status()).toEqual({ type: 'Connected' }));
    release();
  });

  it('reconnects to the new room when the secret changes', async () => {
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const b = createDevice(relay, { secret: OTHER_SECRET, deviceName: 'B' });
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(a.status()).toEqual({ type: 'Connected' }));
    expect(a.peers()).toEqual([]);

    a.settings.set({ secret: OTHER_SECRET, deviceName: 'A' });

    await vi.waitFor(() => {
      expect(a.peers()).toEqual(['B']);
      expect(b.peers()).toEqual(['A']);
    });
    expect(a.sockets).toHaveLength(2);
    expect(a.sockets[0].readyState).toBe(3);
    releases.forEach((release) => release());
  });

  it('sends a new hello when the device name changes', async () => {
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' });
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(b.peers()).toEqual(['A']));

    a.settings.set({ secret: SECRET, deviceName: 'Laptop' });

    await vi.waitFor(() => expect(b.peers()).toEqual(['Laptop']));
    expect(relay.sockets).toHaveLength(2);
    releases.forEach((release) => release());
  });

  it('reconnects with backoff after the relay restarts and restores presence', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' });
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(a.peers()).toEqual(['B']));

    relay.restart();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.status()).toEqual({ type: 'Connecting' });
    expect(a.peers()).toEqual([]);

    expectDelay(await advanceUntilSockets(relay, 4), 1_000);
    expectDelay(await advanceUntilSockets(relay, 6), 1_000);
    relay.running = true;
    expectDelay(await advanceUntilSockets(relay, 8), 2_000);

    await vi.waitFor(() => {
      expect(a.peers()).toEqual(['B']);
      expect(b.peers()).toEqual(['A']);
      expect(a.status()).toEqual({ type: 'Connected' });
    });
    releases.forEach((release) => release());
  });

  it('starts the backoff over after a successful join', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    relay.running = false;
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const release = a.client.acquire();
    await waitForSockets(relay, 1);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(relay.sockets).toHaveLength(3);
    relay.running = true;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(relay.sockets).toHaveLength(4);
    await vi.waitFor(() => expect(a.status()).toEqual({ type: 'Connected' }));

    relay.restart();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(relay.sockets).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(relay.sockets).toHaveLength(6);
    release();
  });

  it('caps the retry delay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    relay.running = false;
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const release = a.client.acquire();
    await waitForSockets(relay, 1);

    await vi.advanceTimersByTimeAsync(31_000);
    expect(relay.sockets).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(relay.sockets).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(relay.sockets).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(relay.sockets).toHaveLength(8);
    release();
  });

  it('jitters the retry delay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    relay.running = false;
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' }, { random: () => 0 });
    const release = a.client.acquire();
    await waitForSockets(relay, 1);

    await vi.advanceTimersByTimeAsync(799);
    expect(relay.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(relay.sockets).toHaveLength(2);
    release();
  });

  it.each([
    ['the page is hidden', (device: ReturnType<typeof createDevice>) => device.setCondition('visible', false)],
    ['the device goes offline', (device: ReturnType<typeof createDevice>) => device.setCondition('online', false)],
    ['sync is disabled', (device: ReturnType<typeof createDevice>) => device.settings.set({ deviceName: 'A' })],
  ])('cancels a pending reconnect when %s', async (_label, interrupt) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    relay.running = false;
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const release = a.client.acquire();
    await waitForSockets(relay, 1);

    interrupt(a);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(relay.sockets).toHaveLength(1);
    release();
  });

  it.each([
    ['RoomFull', 'room is full', (relay: FakeRelay) => (relay.maxPeers = 0)],
    [
      'UnsupportedVersion',
      'protocol version is unsupported',
      (relay: FakeRelay) =>
        (relay.receive = (socket) => {
          relay.serverSend(socket, { type: 'error', code: 'UnsupportedVersion' });
          relay.disconnect(socket, RelayCloseCode.UnsupportedVersion);
        }),
    ],
  ])('shows the %s error without reconnecting when the %s', async (code, _label, configure) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    configure(relay);
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' });
    const release = a.client.acquire();

    await vi.waitFor(() => expect(a.status()).toEqual({ type: 'Error', code }));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(relay.sockets).toHaveLength(1);
    expect(a.status()).toEqual({ type: 'Error', code });
    release();
  });
});

describe('syncClient over WebRTC', () => {
  function collect(client: ReturnType<typeof createDevice>['client']) {
    const messages: Array<PeerMessage> = [];
    client.messages.subscribe((message) => messages.push(message));
    return messages;
  }

  it('switches to direct and sends messages over the data channel', async () => {
    const relay = new FakeRelay();
    const network = new FakeNetwork();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' }, { createPeerConnection: network.factory('a') });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' }, { createPeerConnection: network.factory('b') });
    const received = collect(b.client);
    const receivedByA = collect(a.client);
    const releases = [a.client.acquire(), b.client.acquire()];

    await vi.waitFor(() => {
      expect(a.transports()).toEqual(['Direct']);
      expect(b.transports()).toEqual(['Direct']);
    });
    expect(network.connections).toHaveLength(2);
    const relayed = relay.forwarded.length;

    for (let index = 0; index < 5; index++) {
      await a.client.send(b.sockets[0].peerId!, 'ping', { index, data: 'x'.repeat(20_000) });
    }

    await vi.waitFor(() => expect(received).toHaveLength(5));
    expect(received.map((message) => (message.body as { index: number }).index)).toEqual([0, 1, 2, 3, 4]);
    expect(relay.forwarded).toHaveLength(relayed);
    expect(received.every((message) => message.kind === 'ping')).toBe(true);

    for (const { payload } of relay.forwarded) {
      expect(payload).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(payload).not.toContain('192.168');
      expect(payload).not.toContain('v=0');
      expect(payload).not.toContain('candidate');
    }
    expect(receivedByA).toEqual([]);
    releases.forEach((release) => release());
  });

  it('closes the peer connections when the client disconnects', async () => {
    const relay = new FakeRelay();
    const network = new FakeNetwork();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' }, { createPeerConnection: network.factory('a') });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' }, { createPeerConnection: network.factory('b') });
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(b.transports()).toEqual(['Direct']));

    a.setCondition('visible', false);

    await vi.waitFor(() => expect(network.connections.every((connection) => connection.closed)).toBe(true));
    await vi.waitFor(() => expect(b.peers()).toEqual([]));
    releases.forEach((release) => release());
  });

  it('stays on the relay when the data channel never opens', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    const network = new FakeNetwork({ connects: false });
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' }, { createPeerConnection: network.factory('a') });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' }, { createPeerConnection: network.factory('b') });
    const received = collect(b.client);
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(network.connections).toHaveLength(2));

    await vi.advanceTimersByTimeAsync(5_000);

    expect(network.connections.every((connection) => connection.closed)).toBe(true);
    expect(a.transports()).toEqual(['Relay']);
    expect(b.transports()).toEqual(['Relay']);

    await a.client.send(b.sockets[0].peerId!, 'ping', 'over relay');
    await vi.waitFor(() => expect(received).toEqual([expect.objectContaining({ kind: 'ping', body: 'over relay' })]));
    releases.forEach((release) => release());
  });

  it('falls back to the relay when an open data channel closes', async () => {
    const relay = new FakeRelay();
    const network = new FakeNetwork();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' }, { createPeerConnection: network.factory('a') });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' }, { createPeerConnection: network.factory('b') });
    const received = collect(a.client);
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(a.transports()).toEqual(['Direct']));

    network.connections[0].channels[0].close();

    await vi.waitFor(() => {
      expect(a.transports()).toEqual(['Relay']);
      expect(b.transports()).toEqual(['Relay']);
    });
    await b.client.send(a.sockets[0].peerId!, 'ping', 'after fallback');
    await vi.waitFor(() => expect(received).toHaveLength(1));
    releases.forEach((release) => release());
  });

  it('stays on the relay when the other device has no WebRTC', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const relay = new FakeRelay();
    const network = new FakeNetwork();
    const a = createDevice(relay, { secret: SECRET, deviceName: 'A' }, { createPeerConnection: network.factory('a') });
    const b = createDevice(relay, { secret: SECRET, deviceName: 'B' });
    const releases = [a.client.acquire(), b.client.acquire()];
    await vi.waitFor(() => expect(a.peers()).toEqual(['B']));

    await vi.advanceTimersByTimeAsync(5_000);

    expect(a.transports()).toEqual(['Relay']);
    expect(b.transports()).toEqual(['Relay']);
    expect(network.connections.length).toBeLessThanOrEqual(1);
    releases.forEach((release) => release());
  });
});

describe('sortPeers', () => {
  it('sorts peers by device name', () => {
    const peer = (deviceName: string, peerId: string) =>
      ({ peerId, deviceName, transport: 'Relay', connectedSince: 0 }) as const;

    const sorted = sortPeers([peer('Zebra', '1'), peer('Äpfel', '2'), peer('Apfel', '3'), peer('Apfel', '0')]);

    expect(sorted.map((p) => p.peerId)).toEqual(['0', '3', '2', '1']);
  });
});
