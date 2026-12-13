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
  Hello: 'hello',
  Bye: 'bye',
  Signal: 'signal',
  SyncRequest: 'sync-request',
  SyncResponse: 'sync-response',
} as const;
export type SyncFrameKind = (typeof SyncFrameKind)[keyof typeof SyncFrameKind];

export const SyncFrame = Schema.Struct({
  v: Schema.Literal(SYNC_FRAME_VERSION),
  kind: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/)),
  msgId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/)),
  seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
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

export function toFrames(kind: string, body: unknown, msgId = randomId()) {
  const chunks = splitUtf8(JSON.stringify(body ?? null));
  return chunks.map((chunk, seq): SyncFrame => ({
    v: SYNC_FRAME_VERSION,
    kind,
    msgId,
    seq,
    final: seq === chunks.length - 1,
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
  finalSeq?: number;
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
    if (frame.seq === 0 && frame.final) {
      return parseMessage(from, frame.kind, frame.body);
    }

    const peerBuffer = buffers.get(from) ?? new Map<string, PendingMessage>();
    buffers.set(from, peerBuffer);

    let pending = peerBuffer.get(frame.msgId);
    if (pending && pending.kind !== frame.kind) {
      dropMessage(from, frame.msgId);
      return undefined;
    }

    const frameBytes = frame.body.length + FRAME_OVERHEAD_BYTES;
    if (peerBytes(from) + frameBytes > maxBytesPerPeer) {
      dropMessage(from, frame.msgId);
      return undefined;
    }

    if (!pending) {
      pending = { kind: frame.kind, chunks: new Map(), bytes: 0, timer: startTimer(from, frame.msgId) };
      peerBuffer.set(frame.msgId, pending);
    } else {
      clearTimeout(pending.timer);
      pending.timer = startTimer(from, frame.msgId);
    }

    if (pending.chunks.has(frame.seq) || (pending.finalSeq !== undefined && frame.seq > pending.finalSeq)) {
      return undefined;
    }
    if (frame.final) {
      if (pending.finalSeq !== undefined || [...pending.chunks.keys()].some((seq) => seq > frame.seq)) {
        dropMessage(from, frame.msgId);
        return undefined;
      }
      pending.finalSeq = frame.seq;
    }

    pending.chunks.set(frame.seq, frame.body);
    pending.bytes += frameBytes;

    if (pending.finalSeq === undefined || pending.chunks.size !== pending.finalSeq + 1) {
      return undefined;
    }

    const chunks = pending.chunks;
    dropMessage(from, frame.msgId);
    const text = Array.from({ length: chunks.size }, (_, seq) => chunks.get(seq)).join('');
    return parseMessage(from, frame.kind, text);
  }

  function startTimer(from: string, msgId: string) {
    return setTimeout(() => dropMessage(from, msgId), timeoutMs);
  }

  function peerBytes(from: string) {
    let bytes = 0;
    for (const pending of buffers.get(from)?.values() ?? []) {
      bytes += pending.bytes;
    }
    return bytes;
  }

  function dropMessage(from: string, msgId: string) {
    const peerBuffer = buffers.get(from);
    const pending = peerBuffer?.get(msgId);
    if (pending) {
      clearTimeout(pending.timer);
      peerBuffer?.delete(msgId);
    }
    if (peerBuffer?.size === 0) {
      buffers.delete(from);
    }
  }

  function dropPeer(from: string) {
    for (const msgId of [...(buffers.get(from)?.keys() ?? [])]) {
      dropMessage(from, msgId);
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
