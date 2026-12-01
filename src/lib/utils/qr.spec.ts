import { describe, expect, it } from 'vitest';
import { createSyncLink } from '#lib/services/sync/syncLink.ts';
import { createQrCode, createQrDecoder, type QrCode, type QrImage } from './qr';

const SECRET = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const MODULE_SIZE = 4;

function renderQrCode({ size, path }: QrCode): QrImage {
  const width = size * MODULE_SIZE;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y, length] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let module = 0; module < Number(length); module++) {
      for (let dy = 0; dy < MODULE_SIZE; dy++) {
        for (let dx = 0; dx < MODULE_SIZE; dx++) {
          const pixel = ((Number(y) * MODULE_SIZE + dy) * width + (Number(x) + module) * MODULE_SIZE + dx) * 4;
          data.fill(0, pixel, pixel + 3);
        }
      }
    }
  }
  return { data, width, height: width };
}

describe('createQrCode', () => {
  it.each(['https://orfarchiv.news', 'https://orfarchiv-git-feature-robins-projects-bb10f956.vercel.app'])(
    'creates a QR code that decodes to the sync link for %s',
    async (origin) => {
      const link = createSyncLink(origin, SECRET);
      const qrCode = createQrCode(link);
      const decode = await createQrDecoder();

      expect(qrCode.path).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/);
      expect(await decode(renderQrCode(qrCode))).toBe(link);
    },
  );

  it('keeps a white quiet zone around the code', () => {
    const { size, path } = createQrCode(createSyncLink('https://orfarchiv.news', SECRET));
    const coordinates = [...path.matchAll(/M(\d+) (\d+)h(\d+)/g)].flatMap(([, x, y, length]) => [
      Number(x),
      Number(y),
      Number(x) + Number(length) - 1,
    ]);

    expect(Math.min(...coordinates)).toBe(2);
    expect(Math.max(...coordinates)).toBe(size - 3);
  });
});

describe('createQrDecoder', () => {
  it('returns undefined for an image without a QR code', async () => {
    const decode = await createQrDecoder();
    const width = 64;

    expect(await decode({ data: new Uint8ClampedArray(width * width * 4).fill(255), width, height: width })).toBe(
      undefined,
    );
  });
});
