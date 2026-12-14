# Peer transport

End-to-end encrypted messaging between browsers that share a secret. Peers find each other through the
[relay](https://github.com/Robin-w151/orfarchiv-relay), connect directly over a WebRTC data channel when possible and
fall back to the relay otherwise. Nothing in this folder knows about bookmarks or sync settings: bookmark sync
(`services/sync/`) is one application built on top of it.

```mermaid
flowchart TB
  app["Application (services/sync)"] --> client["peerClient.ts<br/>lifecycle, reconnect"]
  client --> session["protocol/peerSession.ts<br/>presence, messages"]
  session --> frames["protocol/peerFrames.ts<br/>chunking, encryption, reassembly"]
  frames --> crypto["protocol/peerCrypto.ts<br/>keys, AES-GCM"]
  session --> router["transport/peerTransportRouter.ts<br/>direct or relay per peer"]
  router --> relay["transport/relayTransport.ts<br/>WebSocket to the relay"]
  router --> webrtc["transport/webRtcTransport.ts<br/>WebRTC data channels"]
```

| Path                               | Purpose                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------- |
| `peerClient.ts`                    | Connection lifecycle: acquire/release, visibility, reconnects, status       |
| `protocol/peerCrypto.ts`           | Key derivation from the secret, AES-GCM encryption, random ids              |
| `protocol/peerFrames.ts`           | Frame format, control kinds, chunking, encryption per frame, reassembly     |
| `protocol/peerSession.ts`          | Presence via hello/bye, peer metadata, message delivery                     |
| `transport/peerTransport.ts`       | `PeerTransport` interface shared by all transports                          |
| `transport/relayTransport.ts`      | Relay WebSocket: join a room, rate-limited sending, peer list, close reason |
| `transport/webRtcTransport.ts`     | One `RTCPeerConnection` and data channel per remote peer                    |
| `transport/peerTransportRouter.ts` | Chooses direct or relay per peer, with connect timeout and fallback         |
| `testing/`                         | `FakeSocket` and `FakeNetwork` for unit tests                               |

Shared types live in [`models/peer.ts`](../../models/peer.ts), errors (`PeerDecryptError`, `PeerFrameDecodeError`,
`PeerConnectionClosedError`) in [`errors/errors.ts`](../../errors/errors.ts) and tuning constants (`PEER_*`) in
[`configs/client.ts`](../../configs/client.ts).

## Using the client

```ts
const client = createPeerClient<MyMetadata>({
  relayUrl: 'wss://relay.example/ws',
  namespace: 'my-app',
  config, // Readable<{ secret, metadata } | undefined>
  decodeMetadata, // (value: unknown) => MyMetadata | undefined
  createWebSocket: (url) => new WebSocket(url),
  createPeerConnection: (configuration) => new RTCPeerConnection(configuration), // optional: relay only without it
  iceServers: [{ urls: 'stun:stun.example:3478' }],
  isVisible: () => document.visibilityState === 'visible',
  isOnline: () => navigator.onLine,
  subscribeConditions: (onChange) => {
    /* call onChange on visibility and online changes, return an unsubscribe function */
  },
});

const release = client.acquire(); // connect while at least one holder exists
client.peers; // Readable<Array<Peer<MyMetadata>>>
client.status; // Readable<PeerConnectionStatus>
client.messages; // Observable<PeerMessage>: complete application messages
client.activity; // Observable<PeerFrameActivity>: every frame from a listed peer, e.g. to extend timeouts
await client.send(peerId, 'MyKind', body); // false if not connected or a transport refused a frame
release();
```

`services/sync/syncClient.ts` is the reference adapter: it maps the sync settings to `config`, validates the device
name with `decodeMetadata` and maps `Peer<SyncDeviceMetadata>` to `SyncPeer`.

- **`namespace`** separates applications. It derives the room id and key, the additional data of every frame and the
  WebRTC data channel label. Two apps with the same secret but different namespaces never see each other.
- **`metadata`** is sent to every peer in the hello frame and must be JSON-serializable. Changing it in `config` sends a
  new hello without reconnecting. Hellos whose metadata `decodeMetadata` rejects are ignored, so the peer stays hidden.
- **Message kinds** must match `^[A-Za-z][A-Za-z0-9-]{0,31}$`. `Hello`, `Bye` and `Signal` are reserved (see
  `PeerFrameKind`).
- **Bodies** are any JSON value. Large bodies are split into frames and reassembled transparently.

## Connection lifecycle

The client only connects while `acquire()` has at least one holder, `config` has a secret, and the page is visible and
online. Losing any of these disconnects immediately and the status changes to `Disabled` or `Offline`. A new secret
starts a new connection with a new random peer id.

Each active secret runs in one Effect fiber. Every connection lives in a scope, so a relay close, a disconnect and an
interruption all release it the same way: unsubscribe, send `Bye` to known peers (at most `PEER_BYE_TIMEOUT_MS`), then
close the router, the relay socket and the session.

```mermaid
stateDiagram-v2
  [*] --> Connecting
  Connecting --> Connected: relay sends the first peer list
  Connecting --> Connecting: closed before join, retry (exponential backoff)
  Connected --> Connecting: relay closes (spaced delay)
  Connecting --> Error: room full / unsupported version
  Connected --> Error: room full / unsupported version
```

- **Before the join:** retried with `Schedule.exponential(PEER_RECONNECT_MIN_DELAY_MS)`, jittered by ±20 % and capped at
  `PEER_RECONNECT_MAX_DELAY_MS` (1 s, 2 s, 4 s, … 30 s).
- **After a joined connection closes:** a new connection after a jittered `PEER_RECONNECT_MIN_DELAY_MS`. The retry
  backoff starts over each time.
- **Terminal errors** (`RoomFull`, `UnsupportedVersion`, from the relay's error message or close code) stop reconnecting
  and set `{ type: 'Error', code }` until the secret or the conditions change.
- **Any other failure** (for example key derivation rejecting where `crypto.subtle` is unavailable) is logged and sets
  `{ type: 'Disabled' }`.

The jitter uses Effect's `Random` service, which the client provides from the optional `random` environment function.

## Cryptography

`derivePeerKeys(secret, namespace)` imports the secret as HKDF-SHA-256 key material (empty salt) and derives:

- **Room id:** 256 bits with info `${namespace}/room/v1`, hex encoded. This is the only value derived from the secret
  that the relay sees.
- **Key:** non-extractable AES-GCM-256 with info `${namespace}/key/v1`.

HKDF fits because the secret is expected to be random and high-entropy (sync uses a UUIDv4). A low-entropy password would
need a slow KDF such as PBKDF2 instead. The secret is used as given: validating or normalizing it is the application's
job.

Every frame is encrypted separately with a random 96-bit IV. The payload is `base64url(iv || ciphertext || tag)`. The
additional data `${namespace}/v1|${roomId}|${from}|${to}` binds each frame to its room, sender and receiver, so a frame
can't be replayed to another peer or room.

## Frames

A message `{ kind, body }` is serialized with `JSON.stringify(body)`, split into UTF-8 chunks of at most
`PEER_CHUNK_BYTES` (without splitting surrogate pairs) and sent as frames:

```json
{ "version": 1, "kind": "Hello", "messageId": "<22 chars>", "sequence": 0, "final": true, "body": "<chunk>" }
```

The reassembler collects frames per sender and `messageId` and emits the message once every sequence up to the final
one has arrived. Frames may arrive out of order, and over different transports. It drops:

- a message whose frames disagree on `kind` or announce conflicting final frames,
- duplicate frames and frames after the final sequence,
- a message that receives no new frame for `PEER_REASSEMBLY_TIMEOUT_MS`,
- messages from a sender that would exceed `PEER_REASSEMBLY_MAX_BYTES_PER_PEER` of buffered data.

Frames that fail to decrypt or decode are dropped silently.

## Session

`createPeerSession` turns the relay's peer list and incoming frames into a list of peers and their messages. Both inputs
go through one ordered queue: decryption is asynchronous, and handling them separately could re-add a peer from a late
hello after it already left.

- When a peer appears in the relay's list, the session sends it a `Hello` with `{ protocol, metadata }`. A peer is listed
  once the relay lists it, its own hello decrypts and its metadata is accepted, so peers with a different secret never
  show up, and a late hello over a direct channel can't bring back a peer that already left.
- `Bye` or disappearing from the relay's list removes a peer and drops its partial messages.
- Application messages and activity are only delivered from listed peers. `peers` is sorted by peer id; applications sort
  for display themselves.
- `PEER_PROTOCOL_VERSION` is sent in every hello for future compatibility checks.

## Transports

All transports implement `PeerTransport`: `send(peerId, payload)` returns `false` if the payload can't be sent, and
`onFrame` emits `{ from, payload }`.

### Relay

Opens the WebSocket, joins the room with the peer id and forwards encrypted payloads. Outgoing messages are queued and
sent with a token bucket of `PEER_RELAY_SEND_RATE_PER_SECOND`, below the relay's rate limit. Messages above
`RELAY_MAX_MESSAGE_BYTES` are refused. `onPeers` emits the other peers in the room; `onClose` emits the close code and
the last relay error once. The wire format is defined in `orfarchiv-shared` (`src/relay/`).

### WebRTC

One `RTCPeerConnection` with an ordered data channel per remote peer, using the configured ICE (STUN) servers. Offers,
answers and ICE candidates are sent as `Signal` messages through the encrypted session, so the relay can't read them.
Outgoing payloads are queued while the channel's buffer is above `PEER_DATACHANNEL_BUFFER_HIGH_BYTES`. The transport
emits `Open`, `Closed`, `Interrupted` (ICE disconnected) and `Resumed` events per peer.

### Router

Decides per peer whether frames go direct or through the relay:

1. Of two peers, the one with the lower peer id sends the offer; the other one starts when the first signal arrives.
2. While connecting, frames go through the relay. When the data channel opens, the route switches to direct.
3. The route falls back to the relay for good if the channel doesn't open within `PEER_WEBRTC_CONNECT_TIMEOUT_MS`, closes,
   or stays interrupted for `PEER_WEBRTC_DISCONNECT_GRACE_MS`. It only tries direct again when the peer leaves and
   rejoins the room, or after a reconnect.
4. Without `createPeerConnection` (or when creating one fails), every peer stays on the relay.

`transports` publishes the current route per peer, which the client merges into `Peer.transport`.

## What the relay and STUN server see

Room ids, peer ids, the size and timing of encrypted payloads, and IP addresses. Metadata, message kinds, bodies and
WebRTC signaling are encrypted. The STUN server sees the IP addresses of peers trying to connect directly.

## Constants

| Constant                             | Value  | Used by                             |
| ------------------------------------ | ------ | ----------------------------------- |
| `PEER_FRAME_VERSION`                 | 1      | Frame format                        |
| `PEER_PROTOCOL_VERSION`              | 1      | Hello body                          |
| `PEER_CHUNK_BYTES`                   | 16 KiB | Chunk size per frame                |
| `PEER_REASSEMBLY_TIMEOUT_MS`         | 30 s   | Reassembler                         |
| `PEER_REASSEMBLY_MAX_BYTES_PER_PEER` | 5 MiB  | Reassembler                         |
| `PEER_RECONNECT_MIN_DELAY_MS`        | 1 s    | Client: first and spaced delay      |
| `PEER_RECONNECT_MAX_DELAY_MS`        | 30 s   | Client: retry cap                   |
| `PEER_RELAY_SEND_RATE_PER_SECOND`    | 40     | Relay transport                     |
| `PEER_BYE_TIMEOUT_MS`                | 250 ms | Client: wait for byes on disconnect |
| `PEER_WEBRTC_CONNECT_TIMEOUT_MS`     | 5 s    | Router                              |
| `PEER_WEBRTC_DISCONNECT_GRACE_MS`    | 3 s    | Router                              |
| `PEER_DATACHANNEL_BUFFER_HIGH_BYTES` | 1 MiB  | WebRTC transport                    |

## Testing

- `testing/fakeSocket.ts`: a `WebSocket` stand-in. `relayTransport.spec.ts` drives it directly; `syncClient.spec.ts`
  connects many of them through an in-memory fake relay.
- `testing/fakePeerConnection.ts`: `FakeNetwork` creates linked fake `RTCPeerConnection`s with data channels, so
  WebRTC paths run in Node.
- The client's lifecycle is tested through the sync adapter in `services/sync/syncClient.spec.ts`. Effect sleeps with
  `setTimeout`, so `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })` controls the backoff, and
  `random: () => 0.5` makes the jitter neutral.
