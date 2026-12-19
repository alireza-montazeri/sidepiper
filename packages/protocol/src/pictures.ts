import type { PictureType } from './session';

/** The names people know the kinds by. */
export const PICTURE_NAMES: Readonly<Record<PictureType, string>> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
};

/**
 * The kind of picture these bytes hold, going by how they start, whatever the file is called. Null if they don't start
 * like a picture Claude can look at. Every part that hands on a picture checks this, because Claude Code doesn't.
 */
export function pictureTypeOf(bytes: Uint8Array): PictureType | null {
  const startsWith = (...expected: number[]) => expected.every((byte, index) => bytes[index] === byte);
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(text(0, 6))) return 'image/gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  return null;
}
