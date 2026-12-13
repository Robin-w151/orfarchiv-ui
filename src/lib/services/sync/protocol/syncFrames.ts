import {
  SYNC_ADDITIONAL_DATA_PREFIX,
  SYNC_CHUNK_BYTES,
  SYNC_FRAME_VERSION,
  SYNC_PROTOCOL_VERSION,
  SYNC_REASSEMBLY_MAX_BYTES_PER_PEER,
  SYNC_REASSEMBLY_TIMEOUT_MS,
} from '#lib/configs/client.ts';
import { SyncFrameDecodeError } from '#lib/errors/errors.ts';
import { SyncDeviceName, type SyncKeys } from '#lib/models/sync.ts';
import { Effect, Result, Schema } from 'effect';
import { decrypt, encrypt, randomId } from '#lib/services/sync/protocol/syncCrypto.ts';

export const SyncFrameKind = {
  Hello: 'Hello',
  Bye: 'Bye',
  Signal: 'Signal',
  SyncRequest: 'SyncRequest',
  SyncResponse: 'SyncResponse',
} as const;
export type SyncFrameKind = (typeof SyncFrameKind)[keyof typeof SyncFrameKind];

export const SyncFrame = Schema.Struct({
  version: Schema.Literal(SYNC_FRAME_VERSION),
  kind: Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9-]{0,31}$/)),
  messageId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/)),
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  final: Schema.Boolean,
  body: Schema.String,
});
export type SyncFrame = typeof SyncFrame.Type;

export const SyncHelloBody = Schema.Struct({
  deviceName: SyncDeviceName,
  protocol: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type SyncHelloBody = typeof SyncHelloBody.Type;

export interface SyncMessage {
  readonly from: string;
  readonly kind: string;
  readonly body: unknown;
}

export interface SyncFrameActivity {
  readonly from: string;
  readonly kind: string;
}

const decodeSyncFrameJson = Schema.decodeUnknownResult(Schema.fromJsonString(SyncFrame));
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function createHelloBody(deviceName: string) {
  return { deviceName, protocol: SYNC_PROTOCOL_VERSION } satisfies SyncHelloBody;
}

export function splitUtf8(text: string, maxBytes = SYNC_CHUNK_BYTES) {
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
  return chunks.map((chunk, sequence): SyncFrame => ({
    version: SYNC_FRAME_VERSION,
    kind,
    messageId,
    sequence,
    final: sequence === chunks.length - 1,
    body: chunk,
  }));
}

export function additionalData(roomId: string, fromPeerId: string, toPeerId: string) {
  return textEncoder.encode(`${SYNC_ADDITIONAL_DATA_PREFIX}|${roomId}|${fromPeerId}|${toPeerId}`);
}

export function encodeFrame(keys: SyncKeys, frame: SyncFrame, fromPeerId: string, toPeerId: string) {
  return encrypt(
    keys.key,
    textEncoder.encode(JSON.stringify(frame)),
    additionalData(keys.roomId, fromPeerId, toPeerId),
  );
}

export function decodeFrame(keys: SyncKeys, payload: string, fromPeerId: string, toPeerId: string) {
  return Effect.gen(function* () {
    const plaintext = yield* decrypt(keys.key, payload, additionalData(keys.roomId, fromPeerId, toPeerId));
    const result = decodeSyncFrameJson(textDecoder.decode(plaintext));
    if (Result.isFailure(result)) {
      return yield* Effect.fail(new SyncFrameDecodeError({ cause: result.failure }));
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
  timeoutMs = SYNC_REASSEMBLY_TIMEOUT_MS,
  maxBytesPerPeer = SYNC_REASSEMBLY_MAX_BYTES_PER_PEER,
} = {}) {
  const buffers = new Map<string, Map<string, PendingMessage>>();

  function push(from: string, frame: SyncFrame): SyncMessage | undefined {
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

function parseMessage(from: string, kind: string, text: string): SyncMessage | undefined {
  try {
    return { from, kind, body: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

function isHighSurrogate(code: number) {
  return code >= 0xd800 && code <= 0xdbff;
}
