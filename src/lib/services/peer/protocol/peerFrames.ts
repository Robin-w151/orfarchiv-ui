import {
  PEER_CHUNK_BYTES,
  PEER_FRAME_VERSION,
  PEER_PROTOCOL_VERSION,
  PEER_REASSEMBLY_MAX_BYTES_PER_PEER,
  PEER_REASSEMBLY_TIMEOUT_MS,
} from '#lib/configs/client.ts';
import { PeerFrameDecodeError } from '#lib/errors/errors.ts';
import type { PeerKeys } from '#lib/models/peer.ts';
import { Effect, Result, Schema } from 'effect';
import { decrypt, encrypt, randomId } from '#lib/services/peer/protocol/peerCrypto.ts';

export const PeerFrameKind = {
  Hello: 'Hello',
  Bye: 'Bye',
  Signal: 'Signal',
} as const;
export type PeerFrameKind = (typeof PeerFrameKind)[keyof typeof PeerFrameKind];

export const PeerFrame = Schema.Struct({
  version: Schema.Literal(PEER_FRAME_VERSION),
  kind: Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9-]{0,31}$/)),
  messageId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/)),
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  final: Schema.Boolean,
  body: Schema.String,
});
export type PeerFrame = typeof PeerFrame.Type;

export const PeerHelloBody = Schema.Struct({
  protocol: Schema.Int.check(Schema.isGreaterThan(0)),
  metadata: Schema.Unknown,
});
export type PeerHelloBody = typeof PeerHelloBody.Type;

export interface PeerMessage {
  readonly from: string;
  readonly kind: string;
  readonly body: unknown;
}

export interface PeerFrameActivity {
  readonly from: string;
  readonly kind: string;
}

const decodePeerFrameJson = Schema.decodeUnknownResult(Schema.fromJsonString(PeerFrame));
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function createHelloBody(metadata: unknown) {
  return { protocol: PEER_PROTOCOL_VERSION, metadata } satisfies PeerHelloBody;
}

export function splitUtf8(text: string, maxBytes = PEER_CHUNK_BYTES) {
  const buffer = new Uint8Array(maxBytes);
  const chunks: Array<string> = [];
  let position = 0;
  do {
    let end = Math.min(text.length, position + maxBytes);
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) {
      end--;
    }
    const { read } = textEncoder.encodeInto(text.slice(position, end), buffer);
    if (read === 0 && position < text.length) {
      throw new RangeError('Chunk size is too small');
    }
    chunks.push(text.slice(position, position + read));
    position += read;
  } while (position < text.length);
  return chunks;
}

export function toFrames(kind: string, body: unknown, messageId = randomId()) {
  const chunks = splitUtf8(JSON.stringify(body ?? null));
  return chunks.map((chunk, sequence): PeerFrame => ({
    version: PEER_FRAME_VERSION,
    kind,
    messageId,
    sequence,
    final: sequence === chunks.length - 1,
    body: chunk,
  }));
}

export function additionalData({ namespace, roomId }: PeerKeys, fromPeerId: string, toPeerId: string) {
  return textEncoder.encode(`${namespace}/v1|${roomId}|${fromPeerId}|${toPeerId}`);
}

export function encodeFrame(keys: PeerKeys, frame: PeerFrame, fromPeerId: string, toPeerId: string) {
  return encrypt(keys.key, textEncoder.encode(JSON.stringify(frame)), additionalData(keys, fromPeerId, toPeerId));
}

export function decodeFrame(keys: PeerKeys, payload: string, fromPeerId: string, toPeerId: string) {
  return Effect.gen(function* () {
    const plaintext = yield* decrypt(keys.key, payload, additionalData(keys, fromPeerId, toPeerId));
    const result = decodePeerFrameJson(textDecoder.decode(plaintext));
    if (Result.isFailure(result)) {
      return yield* Effect.fail(new PeerFrameDecodeError({ cause: result.failure }));
    }
    return result.success;
  });
}

interface PendingMessage {
  readonly kind: string;
  readonly chunks: Map<number, string>;
  finalSequence?: number;
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
}

const FRAME_OVERHEAD_BYTES = 64;

export function createFrameReassembler({
  timeoutMs = PEER_REASSEMBLY_TIMEOUT_MS,
  maxBytesPerPeer = PEER_REASSEMBLY_MAX_BYTES_PER_PEER,
} = {}) {
  const buffers = new Map<string, Map<string, PendingMessage>>();

  function push(from: string, frame: PeerFrame): PeerMessage | undefined {
    if (frame.sequence === 0 && frame.final) {
      return parseMessage(from, frame.kind, frame.body);
    }

    const peerBuffer = buffers.get(from) ?? new Map<string, PendingMessage>();
    buffers.set(from, peerBuffer);

    let pending = peerBuffer.get(frame.messageId);
    if (pending && pending.kind !== frame.kind) {
      dropMessage(from, frame.messageId);
      return undefined;
    }

    const frameBytes = frame.body.length + FRAME_OVERHEAD_BYTES;
    if (peerBytes(from) + frameBytes > maxBytesPerPeer) {
      dropMessage(from, frame.messageId);
      return undefined;
    }

    if (!pending) {
      pending = { kind: frame.kind, chunks: new Map(), bytes: 0, timer: startTimer(from, frame.messageId) };
      peerBuffer.set(frame.messageId, pending);
    } else {
      clearTimeout(pending.timer);
      pending.timer = startTimer(from, frame.messageId);
    }

    if (
      pending.chunks.has(frame.sequence) ||
      (pending.finalSequence !== undefined && frame.sequence > pending.finalSequence)
    ) {
      return undefined;
    }
    if (frame.final) {
      if (
        pending.finalSequence !== undefined ||
        [...pending.chunks.keys()].some((sequence) => sequence > frame.sequence)
      ) {
        dropMessage(from, frame.messageId);
        return undefined;
      }
      pending.finalSequence = frame.sequence;
    }

    pending.chunks.set(frame.sequence, frame.body);
    pending.bytes += frameBytes;

    if (pending.finalSequence === undefined || pending.chunks.size !== pending.finalSequence + 1) {
      return undefined;
    }

    const chunks = pending.chunks;
    dropMessage(from, frame.messageId);
    const text = Array.from({ length: chunks.size }, (_, sequence) => chunks.get(sequence)).join('');
    return parseMessage(from, frame.kind, text);
  }

  function startTimer(from: string, messageId: string) {
    return setTimeout(() => dropMessage(from, messageId), timeoutMs);
  }

  function peerBytes(from: string) {
    let bytes = 0;
    for (const pending of buffers.get(from)?.values() ?? []) {
      bytes += pending.bytes;
    }
    return bytes;
  }

  function dropMessage(from: string, messageId: string) {
    const peerBuffer = buffers.get(from);
    const pending = peerBuffer?.get(messageId);
    if (pending) {
      clearTimeout(pending.timer);
      peerBuffer?.delete(messageId);
    }
    if (peerBuffer?.size === 0) {
      buffers.delete(from);
    }
  }

  function dropPeer(from: string) {
    for (const messageId of [...(buffers.get(from)?.keys() ?? [])]) {
      dropMessage(from, messageId);
    }
  }

  function clear() {
    for (const from of [...buffers.keys()]) {
      dropPeer(from);
    }
  }

  function pendingCount(from: string) {
    return buffers.get(from)?.size ?? 0;
  }

  return { push, dropPeer, clear, pendingCount, bufferedBytes: peerBytes };
}

export type FrameReassembler = ReturnType<typeof createFrameReassembler>;

function parseMessage(from: string, kind: string, text: string): PeerMessage | undefined {
  try {
    return { from, kind, body: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

function isHighSurrogate(code: number) {
  return code >= 0xd800 && code <= 0xdbff;
}
