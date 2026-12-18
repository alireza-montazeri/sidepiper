/**
 * Small files that start and end like real pictures of each kind, with the size they say they have. They hold no real
 * image data, so only a stand-in for the browser can "decode" them. Built here byte by byte, so that the code under test
 * isn't what makes them.
 */

export type PictureKind = 'png' | 'jpeg' | 'gif' | 'webp';

export const PICTURE_TYPES = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' } as const;

interface Options {
  /** Makes the file at least this many bytes long, with data that a picture may hold. */
  readonly size?: number;
}

export function picture(kind: PictureKind, width: number, height: number, options: Options = {}): Uint8Array<ArrayBuffer> {
  switch (kind) {
    case 'png':
      return png(width, height, options);
    case 'jpeg':
      return jpeg(width, height, options);
    case 'gif':
      return gif(width, height, options);
    case 'webp':
      return webp(width, height, options);
  }
}

function png(width: number, height: number, { size = 0 }: Options): Uint8Array<ArrayBuffer> {
  const header = [...bigEndian(width, 4), ...bigEndian(height, 4), 8, 6, 0, 0, 0];
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  // The header, then the chunk that pads it, and the last one.
  const fixed = signature.length + (12 + header.length) + 12 * 2;
  const padding = Math.max(0, size - fixed);
  const parts = [signature, chunk('IHDR', header)];
  if (padding > 0) parts.push(chunk('zzZz', new Uint8Array(padding)));
  parts.push(chunk('IEND', []));
  return join(parts);
}

function jpeg(width: number, height: number, { size = 0 }: Options): Uint8Array<ArrayBuffer> {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 0x08, ...bigEndian(height, 2), ...bigEndian(width, 2), 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  const sos = [0xff, 0xda, 0x00, 0x0c, 0x03, 1, 0x00, 2, 0x11, 3, 0x11, 0x00, 0x3f, 0x00];
  const scan = new Uint8Array(Math.max(16, size - app0.length - sof0.length - sos.length - 4)).fill(0x55);
  return join([[0xff, 0xd8], app0, sof0, sos, scan, [0xff, 0xd9]]);
}

function gif(width: number, height: number, { size = 0 }: Options): Uint8Array<ArrayBuffer> {
  const screen = [...littleEndian(width, 2), ...littleEndian(height, 2), 0x00, 0x00, 0x00];
  const image = [0x2c, 0, 0, 0, 0, ...littleEndian(width, 2), ...littleEndian(height, 2), 0x00, 0x02, 0x02, 0x44, 0x01, 0x00];
  const comment: number[] = [];
  for (let left = size - 13 - image.length - 1; left > 3; left -= 258) comment.push(0x21, 0xfe, 255, ...new Array<number>(255).fill(0x41), 0);
  return join([ascii('GIF89a'), screen, comment, image, [0x3b]]);
}

function webp(width: number, height: number, { size = 0 }: Options): Uint8Array<ArrayBuffer> {
  const vp8x = [...ascii('VP8X'), ...littleEndian(10, 4), 0, 0, 0, 0, ...littleEndian(width - 1, 3), ...littleEndian(height - 1, 3)];
  const padding = Math.max(0, size - 12 - vp8x.length - 8);
  const extra = padding > 0 ? [...ascii('PAD '), ...littleEndian(padding, 4), ...new Array<number>(padding).fill(0)] : [];
  const body = [...ascii('WEBP'), ...vp8x, ...extra];
  return join([[...ascii('RIFF'), ...littleEndian(body.length, 4)], body]);
}

/** The kind and size that the header of one of these pictures says. Null if it has no header where its kind puts it. */
export function readPicture(bytes: Uint8Array): { kind: PictureKind; width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  try {
    if (bytes[0] === 0x89 && text(1, 4) === 'PNG' && text(12, 16) === 'IHDR') {
      return { kind: 'png', width: view.getUint32(16), height: view.getUint32(20) };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      for (let at = 2; at + 9 < bytes.length; at += 2 + view.getUint16(at + 2)) {
        if (bytes[at] !== 0xff) return null;
        if (bytes[at + 1] === 0xc0) return { kind: 'jpeg', width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      }
      return null;
    }
    if (text(0, 4) === 'GIF8') return { kind: 'gif', width: view.getUint16(6, true), height: view.getUint16(8, true) };
    if (text(0, 4) === 'RIFF' && text(12, 16) === 'VP8X') {
      const side = (at: number) => (view.getUint16(at, true) | (view.getUint8(at + 2) << 16)) + 1;
      return { kind: 'webp', width: side(24), height: side(27) };
    }
  } catch {
    // Too short for the header it starts.
  }
  return null;
}

function chunk(type: string, data: ArrayLike<number>): Uint8Array {
  const typed = join([ascii(type), data]);
  return join([bigEndian(data.length, 4), typed, bigEndian(crc32(typed), 4)]);
}

function ascii(text: string): number[] {
  return Array.from(text, (letter) => letter.charCodeAt(0));
}

function bigEndian(value: number, bytes: number): number[] {
  return Array.from({ length: bytes }, (_, index) => (value >>> (8 * (bytes - 1 - index))) & 0xff);
}

function littleEndian(value: number, bytes: number): number[] {
  return Array.from({ length: bytes }, (_, index) => (value >>> (8 * index)) & 0xff);
}

function join(parts: readonly ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
