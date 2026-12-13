import { RELAY_MAX_MESSAGE_BYTES } from '#common/relay/relay.constants.ts';
import { encodeRelayClientMessage } from '#common/relay/relay.ts';
import { SYNC_CHUNK_BYTES } from '#lib/configs/client.ts';
import type { SyncKeys, SyncPeer } from '#lib/models/sync.ts';
import { Effect } from 'effect';
import { BehaviorSubject, Subject } from 'rxjs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveSyncKeys, randomId } from '#lib/services/sync/protocol/syncCrypto.ts';
import { SyncFrameKind, encodeFrame, toFrames, type SyncMessage } from '#lib/services/sync/protocol/syncFrames.ts';
import { createSyncSession, sortPeers, type SyncSession } from '#lib/services/sync/protocol/syncSession.ts';
import type { SyncTransportFrame } from '#lib/services/sync/transport/syncTransport.ts';

const SECRET = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_SECRET = '9b2c6e1a-7d4f-4a3b-8c5e-1f0a2b3c4d5e';

interface Sent {
  from: string;
  to: string;
  payload: string;
}

let keys: SyncKeys;
let otherKeys: SyncKeys;

beforeAll(async () => {
  keys = await Effect.runPromise(deriveSyncKeys(SECRET));
  otherKeys = await Effect.runPromise(deriveSyncKeys(OTHER_SECRET));
});

function createHub() {
  const members = new Map<
    string,
    { frames: Subject<SyncTransportFrame>; peers: BehaviorSubject<ReadonlyArray<string>>; announced: boolean }
  >();
  const sent: Array<Sent> = [];
  let intercept: (sent: Sent) => Sent | undefined = (value) => value;

  function broadcast() {
    for (const [id, member] of members) {
      member.peers.next(
        [...members.entries()].filter(([other, { announced }]) => other !== id && announced).map(([other]) => other),
      );
    }
  }

  function deliver(message: Sent) {
    const routed = intercept(message);
    if (routed) {
      members.get(routed.to)?.frames.next({ from: routed.from, payload: routed.payload });
    }
  }

  function connect(
    id: string,
    sessionKeys: SyncKeys,
    deviceName: string,
    { now, announced = true }: { now?: () => number; announced?: boolean } = {},
  ) {
    const frames = new Subject<SyncTransportFrame>();
    const peers = new BehaviorSubject<ReadonlyArray<string>>([]);
    members.set(id, { frames, peers, announced });
    const session = createSyncSession({
      transport: {
        send: (to, payload) => {
          const message = { from: id, to, payload };
          sent.push(message);
          queueMicrotask(() => deliver(message));
          return true;
        },
        onFrame: frames.asObservable(),
      },
      relayPeers: peers.asObservable(),
      keys: sessionKeys,
      peerId: id,
      deviceName,
      now,
    });
    broadcast();
    return session;
  }

  function disconnect(id: string) {
    members.delete(id);
    broadcast();
  }

  function inject(message: Sent) {
    deliver(message);
  }

  return {
    connect,
    disconnect,
    inject,
    sent,
    setIntercept: (fn: typeof intercept) => (intercept = fn),
  };
}

function watch(session: SyncSession) {
  const state = { peers: [] as Array<SyncPeer>, messages: [] as Array<SyncMessage> };
  session.peers.subscribe((peers) => (state.peers = peers));
  session.messages.subscribe((message) => state.messages.push(message));
  return state;
}

async function settle(sender: SyncSession, receiverId: string, receiver: ReturnType<typeof watch>) {
  const token = randomId();
  await sender.send(receiverId, 'ping', token);
  await vi.waitFor(() =>
    expect(receiver.messages).toContainEqual(expect.objectContaining({ kind: 'ping', body: token })),
  );
}

function sentBetween(hub: ReturnType<typeof createHub>, from: string, to: string) {
  return hub.sent.filter((message) => message.from === from && message.to === to).length;
}

function names(peers: Array<SyncPeer>) {
  return peers.map((peer) => peer.deviceName);
}

describe('syncSession presence', () => {
  it('lists peers once their hello decrypts', async () => {
    const hub = createHub();
    const idA = randomId();
    const idB = randomId();
    const a = watch(hub.connect(idA, keys, 'Laptop', { now: () => 1000 }));
    const b = watch(hub.connect(idB, keys, 'Handy'));

    await vi.waitFor(() => {
      expect(a.peers).toEqual([{ peerId: idB, deviceName: 'Handy', transport: 'relay', connectedSince: 1000 }]);
      expect(names(b.peers)).toEqual(['Laptop']);
    });
  });

  it('never lists peers with a different key', async () => {
    const hub = createHub();
    const [idA, idB, idC, idD] = [randomId(), randomId(), randomId(), randomId()];
    const sessionA = hub.connect(idA, keys, 'A');
    const sessionB = hub.connect(idB, keys, 'B');
    const sessionC = hub.connect(idC, otherKeys, 'C');
    const sessionD = hub.connect(idD, otherKeys, 'D');
    const [a, b, c, d] = [sessionA, sessionB, sessionC, sessionD].map(watch);

    await vi.waitFor(() => {
      expect(names(a.peers)).toEqual(['B']);
      expect(names(b.peers)).toEqual(['A']);
      expect(names(c.peers)).toEqual(['D']);
      expect(names(d.peers)).toEqual(['C']);
      for (const [from, to] of [
        [idC, idA],
        [idC, idB],
        [idA, idC],
        [idB, idC],
      ]) {
        expect(sentBetween(hub, from, to)).toBeGreaterThan(0);
      }
    });
    await settle(sessionB, idA, a);
    await settle(sessionA, idB, b);
    await settle(sessionD, idC, c);

    expect(names(a.peers)).toEqual(['B']);
    expect(names(b.peers)).toEqual(['A']);
    expect(names(c.peers)).toEqual(['D']);
  });

  it('sorts peers by device name', () => {
    const peer = (deviceName: string, peerId: string) =>
      ({ peerId, deviceName, transport: 'relay', connectedSince: 0 }) as const;

    const sorted = sortPeers([peer('Zebra', '1'), peer('Äpfel', '2'), peer('Apfel', '3'), peer('Apfel', '0')]);

    expect(sorted.map((p) => p.peerId)).toEqual(['0', '3', '2', '1']);
  });

  it('removes peers that leave the relay', async () => {
    const hub = createHub();
    const idB = randomId();
    const a = watch(hub.connect(randomId(), keys, 'A'));
    hub.connect(idB, keys, 'B');
    await vi.waitFor(() => expect(names(a.peers)).toEqual(['B']));

    hub.disconnect(idB);

    await vi.waitFor(() => expect(a.peers).toEqual([]));
  });

  it('removes peers that say bye', async () => {
    const hub = createHub();
    const a = watch(hub.connect(randomId(), keys, 'A'));
    const b = hub.connect(randomId(), keys, 'B');
    await vi.waitFor(() => expect(names(a.peers)).toEqual(['B']));

    await b.sayBye();

    await vi.waitFor(() => expect(a.peers).toEqual([]));
  });

  it('answers a hello from a peer that the relay has not announced yet', async () => {
    const hub = createHub();
    const a = watch(hub.connect(randomId(), keys, 'A'));
    const b = watch(hub.connect(randomId(), keys, 'B', { announced: false }));

    await vi.waitFor(() => {
      expect(names(a.peers)).toEqual(['B']);
      expect(names(b.peers)).toEqual(['A']);
    });
  });

  it('updates the device name of a peer when it sends a new hello', async () => {
    const hub = createHub();
    const a = watch(hub.connect(randomId(), keys, 'A'));
    const b = hub.connect(randomId(), keys, 'B');
    await vi.waitFor(() => expect(names(a.peers)).toEqual(['B']));
    const connectedSince = a.peers[0].connectedSince;

    b.setDeviceName('Tablet');

    await vi.waitFor(() => expect(names(a.peers)).toEqual(['Tablet']));
    expect(a.peers[0].connectedSince).toBe(connectedSince);
  });

  it.each([
    ['garbage', () => 'not-a-payload'],
    ['a frame for another receiver', async (from: string) => encodeHello(from, randomId())],
    ['a frame with another key', async (from: string, to: string) => encodeHello(from, to, otherKeys)],
  ])('drops %s without affecting presence', async (_label, makePayload) => {
    const hub = createHub();
    const idA = randomId();
    const idB = randomId();
    const a = watch(hub.connect(idA, keys, 'A'));
    const b = hub.connect(idB, keys, 'B');
    await vi.waitFor(() => expect(names(a.peers)).toEqual(['B']));

    const intruder = randomId();
    hub.inject({ from: intruder, to: idA, payload: await makePayload(intruder, idA) });
    hub.inject({ from: idB, to: idA, payload: await makePayload(idB, idA) });
    await settle(b, idA, a);

    expect(names(a.peers)).toEqual(['B']);
  });

  it('ignores hellos with an invalid body', async () => {
    const hub = createHub();
    const idA = randomId();
    const idB = randomId();
    const a = watch(hub.connect(idA, keys, 'A'));
    const b = hub.connect(idB, keys, 'B');
    await vi.waitFor(() => expect(names(a.peers)).toEqual(['B']));
    const intruder = randomId();

    const payload = await Effect.runPromise(
      encodeFrame(keys, toFrames(SyncFrameKind.Hello, { deviceName: '', protocol: 1 })[0], intruder, idA),
    );
    hub.inject({ from: intruder, to: idA, payload });
    await settle(b, idA, a);

    expect(names(a.peers)).toEqual(['B']);
  });

  it('drops frames whose sender is relabelled to another peer in the same room', async () => {
    const hub = createHub();
    const idA = randomId();
    const idB = randomId();
    const idC = randomId();
    const a = hub.connect(idA, keys, 'A');
    const b = watch(hub.connect(idB, keys, 'B'));
    const c = hub.connect(idC, keys, 'C');
    await vi.waitFor(() => expect(names(b.peers)).toEqual(['A', 'C']));
    hub.setIntercept((message) => (message.from === idA && message.to === idB ? { ...message, from: idC } : message));
    hub.sent.length = 0;

    a.setDeviceName('Renamed');
    await a.send(idB, 'test', 'relabelled');
    await vi.waitFor(() => expect(sentBetween(hub, idA, idB)).toBe(2));
    await settle(c, idB, b);

    expect(b.messages.filter((message) => message.kind !== 'ping')).toEqual([]);
    expect(names(b.peers)).toEqual(['A', 'C']);
  });
});

describe('syncSession messages', () => {
  it('chunks a 100 KiB message into relay frames of at most 64 KiB', async () => {
    const hub = createHub();
    const idA = randomId();
    const idB = randomId();
    const a = hub.connect(idA, keys, 'A');
    const b = watch(hub.connect(idB, keys, 'B'));
    await vi.waitFor(() => expect(names(b.peers)).toEqual(['A']));
    hub.sent.length = 0;
    const body = { text: '"\\'.repeat(50 * 1024) };

    await expect(a.send(idB, 'test', body)).resolves.toBe(true);

    await vi.waitFor(() => expect(b.messages).toEqual([{ from: idA, kind: 'test', body }]));
    expect(hub.sent.length).toBeGreaterThan(Math.ceil(JSON.stringify(body).length / SYNC_CHUNK_BYTES) - 1);
    for (const { to, payload } of hub.sent) {
      const relayFrame = encodeRelayClientMessage({ type: 'send', to, payload });
      expect(new TextEncoder().encode(relayFrame).length).toBeLessThanOrEqual(RELAY_MAX_MESSAGE_BYTES);
    }
  });

  it('reports every received chunk of a known peer as activity', async () => {
    const hub = createHub();
    const idA = randomId();
    const idB = randomId();
    const a = hub.connect(idA, keys, 'A');
    const sessionB = hub.connect(idB, keys, 'B');
    const b = watch(sessionB);
    const activity: Array<{ from: string; kind: string }> = [];
    sessionB.activity.subscribe((event) => activity.push(event));
    await vi.waitFor(() => expect(names(b.peers)).toEqual(['A']));
    activity.length = 0;
    const stranger = randomId();
    hub.inject({
      from: stranger,
      to: idB,
      payload: await Effect.runPromise(encodeFrame(keys, toFrames('test', 1)[0], stranger, idB)),
    });
    const body = 'x'.repeat(3 * SYNC_CHUNK_BYTES);

    await a.send(idB, 'test', body);

    await vi.waitFor(() => expect(b.messages).toContainEqual({ from: idA, kind: 'test', body }));
    expect(activity).toEqual(Array.from({ length: 4 }, () => ({ from: idA, kind: 'test' })));
  });

  it('only forwards messages from peers whose hello was received', async () => {
    const hub = createHub();
    const idA = randomId();
    const idB = randomId();
    const a = watch(hub.connect(idA, keys, 'A'));
    const b = hub.connect(idB, keys, 'B');
    await vi.waitFor(() => expect(names(a.peers)).toEqual(['B']));
    const stranger = randomId();
    const payload = await Effect.runPromise(encodeFrame(keys, toFrames('test', 1)[0], stranger, idA));

    hub.inject({ from: stranger, to: idA, payload });
    await settle(b, idA, a);

    expect(a.messages.filter((message) => message.kind !== 'ping')).toEqual([]);
  });

  it('stops sending and clears presence when disposed', async () => {
    const hub = createHub();
    const idB = randomId();
    const session = hub.connect(randomId(), keys, 'A');
    const a = watch(session);
    hub.connect(idB, keys, 'B');
    await vi.waitFor(() => expect(names(a.peers)).toEqual(['B']));

    session.dispose();

    expect(a.peers).toEqual([]);
    await expect(session.send(idB, 'test', 1)).resolves.toBe(false);
  });
});

function encodeHello(from: string, to: string, encodeKeys = keys) {
  return Effect.runPromise(
    encodeFrame(encodeKeys, toFrames(SyncFrameKind.Hello, { deviceName: 'Intruder', protocol: 1 })[0], from, to),
  );
}
