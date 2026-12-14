import { encode } from 'uqr';

export interface QrCode {
  readonly size: number;
  readonly path: string;
}

export interface QrImage {
  readonly data: Uint8ClampedArray<ArrayBuffer>;
  readonly width: number;
  readonly height: number;
}

export type QrDecoder = (image: QrImage) => Promise<string | undefined>;

interface BarcodeDetectorInstance {
  detect(image: ImageData): Promise<Array<{ rawValue: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options: { formats: Array<string> }): BarcodeDetectorInstance;
  getSupportedFormats?: () => Promise<Array<string>>;
}

const QR_FORMAT = 'qr_code';

export function createQrCode(text: string): QrCode {
  const { size, data } = encode(text, { ecc: 'M', border: 2 });
  return { size, path: createQrPath(data) };
}

function createQrPath(data: ReadonlyArray<ReadonlyArray<boolean>>): string {
  const segments: Array<string> = [];
  data.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) {
        x++;
      }
      segments.push(`M${start} ${y}h${x - start}v1h-${x - start}z`);
    }
  });
  return segments.join('');
}

export async function createQrDecoder(): Promise<QrDecoder> {
  const detector = await createBarcodeDetector();
  if (detector) {
    return async (image) => {
      const barcodes = await detector.detect(new ImageData(image.data, image.width, image.height));
      return barcodes[0]?.rawValue;
    };
  }

  const { default: jsQR } = await import('jsqr');
  return (image) => Promise.resolve(jsQR(image.data, image.width, image.height)?.data);
}

async function createBarcodeDetector(): Promise<BarcodeDetectorInstance | undefined> {
  const BarcodeDetector = (globalThis as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  if (!BarcodeDetector) {
    return undefined;
  }

  try {
    const formats = (await BarcodeDetector.getSupportedFormats?.()) ?? [QR_FORMAT];
    return formats.includes(QR_FORMAT) ? new BarcodeDetector({ formats: [QR_FORMAT] }) : undefined;
  } catch {
    return undefined;
  }
}
