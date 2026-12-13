import { SYNC_CHUNK_BYTES } from '#lib/configs/client.ts';
import { SyncDecryptError, SyncFrameDecodeError } from '#lib/errors/errors.ts';
import { Effect, Result } from 'effect';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveSyncKeys, encrypt, randomId } from '#lib/services/sync/protocol/syncCrypto.ts';
import {
  additionalData,
  createFrameReassembler,
  decodeFrame,
  encodeFrame,
  splitUtf8,
  toFrames,
  type SyncFrame,
} from '#lib/services/sync/protocol/syncFrames.ts';

const SECRET = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_SECRET = '9b2c6e1a-7d4f-4a3b-8c5e-1f0a2b3c4d5e';
const PEER_A = 'AAAAAAAAAAAAAAAAAAAAAA';
const PEER_B = 'BBBBBBBBBBBBBBBBBBBBBB';
const PEER_C = 'CCCCCCCCCCCCCCCCCCCCCC';
const MIB = 1024 * 1024;

const encoder = new TextEncoder();
let keys: Effect.Success<ReturnType<typeof deriveSyncKeys>>;
let otherKeys: typeof keys;

beforeAll(async () => {
  keys = await Effect.runPromise(deriveSyncKeys(SECRET));
  otherKeys = await Effect.runPromise(deriveSyncKeys(OTHER_SECRET));
});

afterEach(() => {
  vi.useRealTimers();
});

function textOfBytes(bytes: number) {
  return 'x'.repeat(bytes);
}

function reassemble(frames: Array<SyncFrame>, from = PEER_A) {
  const reassembler = createFrameReassembler();
  const messages = frames.map((frame) => reassembler.push(from, frame)).filter(Boolean);
  return { reassembler, messages };
}

describe('splitUtf8', () => {
  it.each([
    [0, 1],
    [1, 1],
    [SYNC_CHUNK_BYTES, 1],
    [SYNC_CHUNK_BYTES + 1, 2],
    [MIB, MIB / SYNC_CHUNK_BYTES],
  ])('splits %i bytes into %i chunks of at most 16 KiB', (bytes, chunkCount) => {
    const text = textOfBytes(bytes);
    const chunks = splitUtf8(text);

    expect(chunks).toHaveLength(chunkCount);
    expect(chunks.join('')).toBe(text);
    for (const chunk of chunks) {
      expect(encoder.encode(chunk).length).toBeLessThanOrEqual(SYNC_CHUNK_BYTES);
    }
  });

  it.each([
    ['2-byte characters', 'ä'],
    ['3-byte characters', '€'],
    ['surrogate pairs', '😀'],
  ])('never splits %s', (_label, character) => {
    const text = `a${character.repeat(SYNC_CHUNK_BYTES)}`;
    const chunks = splitUtf8(text);

    expect(chunks.join('')).toBe(text);
    for (const chunk of chunks) {
      expect(encoder.encode(chunk).length).toBeLessThanOrEqual(SYNC_CHUNK_BYTES);
      expect(chunk).not.toContain('�');
      expect(chunk.isWellFormed()).toBe(true);
    }
  });
});

describe('toFrames and reassembly', () => {
  it.each([
    ['0 B', 0],
    ['1 B', 1],
    ['16 KiB', SYNC_CHUNK_BYTES],
    ['16 KiB + 1', SYNC_CHUNK_BYTES + 1],
    ['1 MiB', MIB],
  ])('round-trips a %s message', (_label, bytes) => {
    const body = { text: textOfBytes(bytes) };
    const frames = toFrames('test', body);

    expect(new Set(frames.map((frame) => frame.messageId)).size).toBe(1);
    expect(frames.map((frame) => frame.sequence)).toEqual(frames.map((_, index) => index));
    expect(frames.filter((frame) => frame.final)).toEqual([frames.at(-1)]);

    const { messages } = reassemble(frames);
    expect(messages).toEqual([{ from: PEER_A, kind: 'test', body }]);
  });

  it('keeps a message of exactly 16 KiB JSON in one frame and splits one byte more', () => {
    expect(toFrames('test', textOfBytes(SYNC_CHUNK_BYTES - 2))).toHaveLength(1);
    expect(toFrames('test', textOfBytes(SYNC_CHUNK_BYTES - 1))).toHaveLength(2);
  });

  it('reassembles frames that arrive out of order', () => {
    const body = { text: textOfBytes(5 * SYNC_CHUNK_BYTES) };
    const frames = toFrames('test', body);
    const shuffled = [frames[3], frames.at(-1)!, frames[0], frames[4], frames[1], frames[2]];

    const { messages, reassembler } = reassemble(shuffled);

    expect(messages).toEqual([{ from: PEER_A, kind: 'test', body }]);
    expect(reassembler.pendingCount(PEER_A)).toBe(0);
  });

  it('keeps messages of different peers and message IDs apart', () => {
    const first = toFrames('test', textOfBytes(2 * SYNC_CHUNK_BYTES));
    const second = toFrames('test', textOfBytes(2 * SYNC_CHUNK_BYTES));
    const reassembler = createFrameReassembler();

    expect(reassembler.push(PEER_A, first[0])).toBeUndefined();
    expect(reassembler.push(PEER_B, first[1])).toBeUndefined();
    expect(reassembler.push(PEER_A, second[0])).toBeUndefined();
    expect(reassembler.pendingCount(PEER_A)).toBe(2);
    expect(reassembler.push(PEER_A, first[1])).toBeUndefined();
    expect(reassembler.push(PEER_A, first[2])?.from).toBe(PEER_A);
    expect(reassembler.pendingCount(PEER_A)).toBe(1);
    expect(reassembler.pendingCount(PEER_B)).toBe(1);
  });

  it('ignores duplicate chunks', () => {
    const body = textOfBytes(2 * SYNC_CHUNK_BYTES);
    const frames = toFrames('test', body);

    const { messages } = reassemble([frames[0], frames[0], frames[1], frames[1], frames[2]]);

    expect(messages).toEqual([{ from: PEER_A, kind: 'test', body }]);
  });

  it('drops incomplete messages after 30 s', () => {
    vi.useFakeTimers();
    const frames = toFrames('test', textOfBytes(2 * SYNC_CHUNK_BYTES));
    const reassembler = createFrameReassembler();

    reassembler.push(PEER_A, frames[0]);
    vi.advanceTimersByTime(29_999);
    reassembler.push(PEER_A, frames[1]);
    vi.advanceTimersByTime(29_999);
    expect(reassembler.pendingCount(PEER_A)).toBe(1);

    vi.advanceTimersByTime(1);
    expect(reassembler.pendingCount(PEER_A)).toBe(0);
    expect(reassembler.push(PEER_A, frames[2])).toBeUndefined();
  });

  it('drops a message once the buffer of a peer exceeds 5 MiB', () => {
    const frames = toFrames('test', textOfBytes(6 * MIB));
    const reassembler = createFrameReassembler();

    const messages = frames.map((frame) => reassembler.push(PEER_A, frame)).filter(Boolean);

    expect(messages).toEqual([]);
    expect(reassembler.bufferedBytes(PEER_A)).toBeLessThanOrEqual(5 * MIB);
  });

  it('still accepts other peers while one peer is at its cap', () => {
    const reassembler = createFrameReassembler({ maxBytesPerPeer: 3 * SYNC_CHUNK_BYTES });
    const large = toFrames('test', textOfBytes(4 * SYNC_CHUNK_BYTES));
    large.slice(0, -1).forEach((frame) => reassembler.push(PEER_A, frame));
    const body = textOfBytes(2 * SYNC_CHUNK_BYTES);

    const messages = toFrames('test', body).map((frame) => reassembler.push(PEER_B, frame));

    expect(messages.at(-1)).toEqual({ from: PEER_B, kind: 'test', body });
  });

  it('drops messages whose chunks disagree on the kind', () => {
    const frames = toFrames('test', textOfBytes(2 * SYNC_CHUNK_BYTES));

    const { messages } = reassemble([frames[0], { ...frames[1], kind: 'other' }, frames[1], frames[2]]);

    expect(messages).toEqual([]);
  });

  it('drops chunks whose body is not valid JSON once assembled', () => {
    const frame: SyncFrame = { version: 1, kind: 'test', messageId: randomId(), sequence: 0, final: true, body: '{' };

    expect(reassemble([frame]).messages).toEqual([]);
  });
});

describe('frame encryption', () => {
  const frame: SyncFrame = {
    version: 1,
    kind: 'Hello',
    messageId: randomId(),
    sequence: 0,
    final: true,
    body: '{"a":1}',
  };

  it('decrypts a frame with the sender, receiver and room as additional data', async () => {
    const payload = await Effect.runPromise(encodeFrame(keys, frame, PEER_A, PEER_B));

    const result = await Effect.runPromise(Effect.result(decodeFrame(keys, payload, PEER_A, PEER_B)));

    expect(Result.getOrThrow(result)).toEqual(frame);
  });

  it('uses the documented additional data format', () => {
    expect(new TextDecoder().decode(additionalData(keys.roomId, PEER_A, PEER_B))).toBe(
      `orfarchiv-sync/v1|${keys.roomId}|${PEER_A}|${PEER_B}`,
    );
  });

  it.each([
    ['a relabelled sender', PEER_C, PEER_B],
    ['a redirected receiver', PEER_A, PEER_C],
    ['swapped peers', PEER_B, PEER_A],
  ])('fails to decrypt with %s', async (_label, from, to) => {
    const payload = await Effect.runPromise(encodeFrame(keys, frame, PEER_A, PEER_B));

    const result = await Effect.runPromise(Effect.result(decodeFrame(keys, payload, from, to)));

    expect(Result.isFailure(result) && result.failure).toBeInstanceOf(SyncDecryptError);
  });

  it('fails to decrypt a frame from another room', async () => {
    const payload = await Effect.runPromise(encodeFrame(otherKeys, frame, PEER_A, PEER_B));

    const result = await Effect.runPromise(Effect.result(decodeFrame(keys, payload, PEER_A, PEER_B)));

    expect(Result.isFailure(result) && result.failure).toBeInstanceOf(SyncDecryptError);
  });

  it.each([
    ['invalid JSON', '{'],
    ['an unknown frame version', JSON.stringify({ ...frame, version: 2 })],
    ['a negative sequence number', JSON.stringify({ ...frame, sequence: -1 })],
    ['an invalid kind', JSON.stringify({ ...frame, kind: 'Hello World' })],
    ['a missing body', JSON.stringify({ ...frame, body: undefined })],
  ])('fails on an authentic frame with %s', async (_label, json) => {
    const payload = await Effect.runPromise(
      encrypt(keys.key, encoder.encode(json), additionalData(keys.roomId, PEER_A, PEER_B)),
    );

    const result = await Effect.runPromise(Effect.result(decodeFrame(keys, payload, PEER_A, PEER_B)));

    expect(Result.isFailure(result) && result.failure).toBeInstanceOf(SyncFrameDecodeError);
  });
});
