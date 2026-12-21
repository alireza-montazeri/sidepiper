/**
 * How SidePiper reads text files, both attached ones and those of the project (D-52). The panel uses this too, so
 * nothing from Node.js or VS Code belongs here.
 */

export interface DecodedText {
  readonly text: string;
  /** "windows-1252" means the file wasn't UTF-8 or UTF-16, so letters of other languages may have come out wrong. */
  readonly encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';
}

/**
 * Windows may save text as UTF-16, which starts with a mark saying so, or in its older Western code page, as Excel saves
 * CSV files. Letters of other languages may then come out wrong. Null if it isn't text.
 */
export function decodeText(bytes: Uint8Array): DecodedText | null {
  const starts = (...expected: number[]) => expected.every((byte, index) => bytes[index] === byte);
  let decoded: DecodedText;
  if (starts(0xef, 0xbb, 0xbf)) decoded = { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' };
  else if (starts(0xff, 0xfe)) decoded = { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  else if (starts(0xfe, 0xff)) decoded = { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' };
  else if (isUnmarkedUtf16(bytes, 1)) decoded = { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-16le' };
  else if (isUnmarkedUtf16(bytes, 0)) decoded = { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'utf-16be' };
  else {
    try {
      decoded = { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
    } catch {
      decoded = { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
    }
  }
  return decoded.text.includes('\0') ? null : decoded;
}

/** English text in UTF-16 without the mark has a zero in every other byte, and only there. */
function isUnmarkedUtf16(bytes: Uint8Array, zeroAt: 0 | 1): boolean {
  const sample = bytes.subarray(0, 512);
  return bytes.length % 2 === 0 && sample.length > 0 && sample.every((byte, index) => (index % 2 === zeroAt) === (byte === 0));
}
