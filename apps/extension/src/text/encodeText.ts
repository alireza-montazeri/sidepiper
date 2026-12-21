import type { DecodedText } from './decodeText';

const MARKS = { 'utf-8': [0xef, 0xbb, 0xbf], 'utf-16le': [0xff, 0xfe], 'utf-16be': [0xfe, 0xff] } as const;

/** The bytes for this text in the encoding of a file, with the same mark at the start if the file has one. */
export function encodeLike(file: Uint8Array, encoding: Exclude<DecodedText['encoding'], 'windows-1252'>, text: string): Uint8Array {
  const mark = MARKS[encoding].every((byte, index) => file[index] === byte) ? MARKS[encoding] : [];
  return Buffer.concat([Uint8Array.from(mark), encode(encoding, text)]);
}

function encode(encoding: keyof typeof MARKS, text: string): Uint8Array {
  if (encoding === 'utf-8') return Buffer.from(text, 'utf8');
  const bytes = Buffer.from(text, 'utf16le');
  return encoding === 'utf-16le' ? bytes : bytes.swap16();
}
