import { PEER_RELAY_SEND_RATE_PER_SECOND } from '#lib/configs/client.ts';
import { decodeRelayServerMessage, encodeRelayClientMessage } from '#common/relay/relay.ts';
import {
  RELAY_MAX_MESSAGE_BYTES,
  RELAY_PROTOCOL_VERSION,
  RelayClientMessageType,
  RelayServerMessageType,
  type RelayErrorCode,
} from '#common/relay/relay.constants.ts';
import { Result } from 'effect';
import { ReplaySubject, Subject, type Observable } from 'rxjs';
import type { PeerTransport, PeerTransportFrame } from '#lib/services/peer/transport/peerTransport.ts';

export interface RelayTransportOptions {
  readonly url: string;
  readonly roomId: string;
  readonly peerId: string;
  readonly createWebSocket: (url: string) => WebSocket;
  readonly sendRatePerSecond?: number;
}

export interface RelayTransportClose {
  readonly code: number;
  readonly error?: RelayErrorCode;
}

export interface RelayTransport extends PeerTransport {
  readonly onPeers: Observable<ReadonlyArray<string>>;
  readonly onClose: Observable<RelayTransportClose>;
  close: () => void;
}

const NORMAL_CLOSE_CODE = 1000;
const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;

export function createRelayTransport({
  url,
  roomId,
  peerId,
  createWebSocket,
  sendRatePerSecond = PEER_RELAY_SEND_RATE_PER_SECOND,
}: RelayTransportOptions): RelayTransport {
  const onFrame = new Subject<PeerTransportFrame>();
  const onPeers = new Subject<ReadonlyArray<string>>();
  const onClose = new ReplaySubject<RelayTransportClose>(1);
  const queue: Array<string> = [];
  let tokens = sendRatePerSecond;
  let lastRefill = Date.now();
  let pumpTimer: ReturnType<typeof setTimeout> | undefined;
  let lastError: RelayErrorCode | undefined;
  let closed = false;

  const socket = createWebSocket(url);
  socket.addEventListener('open', handleOpen);
  socket.addEventListener('message', handleMessage);
  socket.addEventListener('close', handleClose);

  function handleOpen() {
    socket.send(
      encodeRelayClientMessage({
        type: RelayClientMessageType.Join,
        room: roomId,
        peerId,
        version: RELAY_PROTOCOL_VERSION,
      }),
    );
  }

  function handleMessage(event: MessageEvent) {
    if (typeof event.data !== 'string') {
      return;
    }
    const result = decodeRelayServerMessage(event.data);
    if (Result.isFailure(result)) {
      return;
    }

    const message = result.success;
    switch (message.type) {
      case RelayServerMessageType.Peers:
        onPeers.next(message.peers.filter((id) => id !== peerId));
        break;
      case RelayServerMessageType.Message:
        onFrame.next({ from: message.from, payload: message.payload });
        break;
      case RelayServerMessageType.Error:
        lastError = message.code;
        break;
    }
  }

  function handleClose(event: CloseEvent) {
    finish({ code: event.code, error: lastError });
  }

  function finish(close: RelayTransportClose) {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(pumpTimer);
    queue.length = 0;
    socket.removeEventListener('open', handleOpen);
    socket.removeEventListener('message', handleMessage);
    socket.removeEventListener('close', handleClose);
    onClose.next(close);
    onClose.complete();
    onFrame.complete();
    onPeers.complete();
  }

  function send(to: string, payload: string) {
    if (closed || socket.readyState !== SOCKET_OPEN) {
      return false;
    }
    const message = encodeRelayClientMessage({ type: RelayClientMessageType.Send, to, payload });
    if (message.length > RELAY_MAX_MESSAGE_BYTES) {
      return false;
    }
    queue.push(message);
    if (!pumpTimer) {
      pump();
    }
    return true;
  }

  function pump() {
    pumpTimer = undefined;
    const now = Date.now();
    tokens = Math.min(sendRatePerSecond, tokens + ((now - lastRefill) / 1000) * sendRatePerSecond);
    lastRefill = now;

    while (queue.length > 0 && tokens >= 1) {
      if (socket.readyState !== SOCKET_OPEN) {
        queue.length = 0;
        return;
      }
      socket.send(queue.shift()!);
      tokens -= 1;
    }

    if (queue.length > 0) {
      pumpTimer = setTimeout(pump, Math.ceil(((1 - tokens) / sendRatePerSecond) * 1000));
    }
  }

  function close() {
    if (socket.readyState === SOCKET_CONNECTING || socket.readyState === SOCKET_OPEN) {
      socket.close(NORMAL_CLOSE_CODE);
    }
    finish({ code: NORMAL_CLOSE_CODE });
  }

  return {
    send,
    onFrame: onFrame.asObservable(),
    onPeers: onPeers.asObservable(),
    onClose: onClose.asObservable(),
    close,
  };
}
