import { SYNC_DATACHANNEL_BUFFER_HIGH_BYTES, SYNC_DATACHANNEL_LABEL } from '#lib/configs/client.ts';
import { Option, Schema } from 'effect';
import { Subject, type Observable } from 'rxjs';
import type { SyncTransport, SyncTransportFrame } from '#lib/services/sync/transport/syncTransport.ts';

export const SyncSignal = Schema.Struct({
  description: Schema.optional(
    Schema.Struct({
      type: Schema.Literals(['offer', 'answer']),
      sdp: Schema.String,
    }),
  ),
  candidate: Schema.optional(
    Schema.Struct({
      candidate: Schema.String,
      sdpMid: Schema.optional(Schema.NullOr(Schema.String)),
      sdpMLineIndex: Schema.optional(Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))),
      usernameFragment: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
export type SyncSignal = typeof SyncSignal.Type;

const decodeSignalOption = Schema.decodeUnknownOption(SyncSignal);

export function decodeSignal(body: unknown) {
  return Option.getOrUndefined(decodeSignalOption(body));
}

export const WebRtcEventType = {
  Open: 'open',
  Closed: 'closed',
  Interrupted: 'interrupted',
  Resumed: 'resumed',
} as const;
export type WebRtcEventType = (typeof WebRtcEventType)[keyof typeof WebRtcEventType];

export interface WebRtcEvent {
  readonly peerId: string;
  readonly type: WebRtcEventType;
}

export interface WebRtcTransportOptions {
  readonly iceServers: ReadonlyArray<RTCIceServer>;
  readonly createPeerConnection: (configuration: RTCConfiguration) => RTCPeerConnection;
  readonly sendSignal: (to: string, signal: SyncSignal) => Promise<boolean>;
  readonly bufferHighBytes?: number;
}

export interface WebRtcTransport extends SyncTransport {
  readonly events: Observable<WebRtcEvent>;
  connect: (remotePeerId: string, initiator: boolean) => boolean;
  handleSignal: (from: string, signal: SyncSignal) => void;
  disconnect: (remotePeerId: string) => void;
  close: () => void;
}

interface Link {
  send: (payload: string) => boolean;
  handleSignal: (signal: SyncSignal) => void;
  close: () => void;
}

export function getIceServers(stunUrl: string | undefined): ReadonlyArray<RTCIceServer> {
  return stunUrl ? [{ urls: stunUrl }] : [];
}

export function createWebRtcTransport({
  iceServers,
  createPeerConnection,
  sendSignal,
  bufferHighBytes = SYNC_DATACHANNEL_BUFFER_HIGH_BYTES,
}: WebRtcTransportOptions): WebRtcTransport {
  const onFrame = new Subject<SyncTransportFrame>();
  const events = new Subject<WebRtcEvent>();
  const links = new Map<string, Link>();
  let closed = false;

  function connect(remotePeerId: string, initiator: boolean) {
    if (closed) {
      return false;
    }
    if (links.has(remotePeerId)) {
      return true;
    }
    try {
      links.set(remotePeerId, createLink(remotePeerId, initiator));
      return true;
    } catch {
      return false;
    }
  }

  function createLink(remote: string, initiator: boolean): Link {
    const connection = createPeerConnection({ iceServers: [...iceServers] });
    const queue: Array<string> = [];
    const pendingCandidates: Array<RTCIceCandidateInit> = [];
    let channel: RTCDataChannel | undefined;
    let outgoing = Promise.resolve();
    let incoming = Promise.resolve();
    let done = false;

    const link: Link = { send, handleSignal, close };

    connection.addEventListener('icecandidate', (event) => {
      if (event.candidate) {
        signal({ candidate: event.candidate.toJSON() as SyncSignal['candidate'] });
      }
    });
    connection.addEventListener('connectionstatechange', () => {
      switch (connection.connectionState) {
        case 'failed':
        case 'closed':
          fail();
          break;
        case 'disconnected':
          emit(WebRtcEventType.Interrupted);
          break;
        case 'connected':
          emit(WebRtcEventType.Resumed);
          break;
      }
    });

    if (initiator) {
      attachChannel(connection.createDataChannel(SYNC_DATACHANNEL_LABEL, { ordered: true }));
      run(async () => {
        await connection.setLocalDescription();
        sendDescription();
      });
    } else {
      connection.addEventListener('datachannel', (event) => {
        if (channel || event.channel.label !== SYNC_DATACHANNEL_LABEL) {
          event.channel.close();
          return;
        }
        attachChannel(event.channel);
      });
    }

    function attachChannel(next: RTCDataChannel) {
      channel = next;
      next.bufferedAmountLowThreshold = bufferHighBytes;
      next.addEventListener('open', handleOpen);
      next.addEventListener('message', (event: MessageEvent) => {
        if (!done && typeof event.data === 'string') {
          onFrame.next({ from: remote, payload: event.data });
        }
      });
      next.addEventListener('close', fail);
      next.addEventListener('bufferedamountlow', pump);
      if (next.readyState === 'open') {
        handleOpen();
      }
    }

    function handleOpen() {
      emit(WebRtcEventType.Open);
      pump();
    }

    function handleSignal({ description, candidate }: SyncSignal) {
      run(async () => {
        if (description && description.type === (initiator ? 'answer' : 'offer') && !connection.remoteDescription) {
          await connection.setRemoteDescription(description);
          if (!initiator) {
            await connection.setLocalDescription();
            sendDescription();
          }
          for (const pending of pendingCandidates.splice(0)) {
            await connection.addIceCandidate(pending);
          }
        }
        if (candidate) {
          if (connection.remoteDescription) {
            await connection.addIceCandidate(candidate);
          } else {
            pendingCandidates.push(candidate);
          }
        }
      });
    }

    function run(task: () => Promise<void>) {
      incoming = incoming.then(() => (done ? undefined : task())).catch(fail);
    }

    function sendDescription() {
      const description = connection.localDescription;
      if (!description || (description.type !== 'offer' && description.type !== 'answer')) {
        throw new Error('Missing local description');
      }
      signal({ description: { type: description.type, sdp: description.sdp } });
    }

    function signal(value: SyncSignal) {
      outgoing = outgoing.then(async () => {
        if (!done) {
          await sendSignal(remote, value).catch(() => false);
        }
      });
    }

    function emit(type: WebRtcEventType) {
      if (!done) {
        events.next({ peerId: remote, type });
      }
    }

    function send(payload: string) {
      if (done || channel?.readyState !== 'open') {
        return false;
      }
      queue.push(payload);
      pump();
      return true;
    }

    function pump() {
      while (!done && channel?.readyState === 'open' && queue.length > 0 && channel.bufferedAmount <= bufferHighBytes) {
        try {
          channel.send(queue.shift()!);
        } catch {
          fail();
        }
      }
    }

    function fail() {
      if (done) {
        return;
      }
      emit(WebRtcEventType.Closed);
      close();
    }

    function close() {
      if (done) {
        return;
      }
      done = true;
      queue.length = 0;
      pendingCandidates.length = 0;
      if (links.get(remote) === link) {
        links.delete(remote);
      }
      channel?.close();
      connection.close();
    }

    return link;
  }

  function send(to: string, payload: string) {
    return links.get(to)?.send(payload) ?? false;
  }

  function handleSignal(from: string, signal: SyncSignal) {
    links.get(from)?.handleSignal(signal);
  }

  function disconnect(remotePeerId: string) {
    links.get(remotePeerId)?.close();
  }

  function close() {
    if (closed) {
      return;
    }
    closed = true;
    for (const link of [...links.values()]) {
      link.close();
    }
    onFrame.complete();
    events.complete();
  }

  return {
    send,
    onFrame: onFrame.asObservable(),
    events: events.asObservable(),
    connect,
    handleSignal,
    disconnect,
    close,
  };
}
