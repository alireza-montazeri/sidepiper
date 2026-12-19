import {
  MAX_ATTACHMENT_NAME,
  MAX_ATTACHMENTS,
  MAX_SENT_BYTES,
  MAX_TEXT_BYTES,
  pictureTypeOf,
  type Attachment,
  type PictureType,
} from '@sidepiper/protocol';
import type { DraftFile, Problem } from '../../src/panel/messages';

/** Claude Code shrinks every picture to this anyway, so sending more only costs time. */
const MAX_PICTURE_SIDE = 2000;

const JPEG_QUALITY = 0.85;

const ACCEPTED = 'SidePiper can attach PNG, JPEG, GIF and WebP pictures, and text files.';

/** A file the user attached in one of three ways: the Attach button, pasting or dropping. */
export interface Picked {
  readonly file: File;
  /** Only a drop can bring a folder, and only the drop can tell. */
  readonly isFolder: boolean;
}

export interface Read {
  /** Ready to send, in the order they were picked. */
  readonly files: Attachment[];
  /** One for each file that was refused, saying why and what to do. The others are still attached. */
  readonly problems: Problem[];
}

/** How much of each limit the message uses so far. */
interface Used {
  count: number;
  textBytes: number;
  sentBytes: number;
}

/**
 * All three ways of attaching lead here, so that every file is checked the same way. Every limit counts the files that
 * are attached already.
 * @param onProgress Told what is being done, while it takes a moment.
 */
export async function readFiles(picked: readonly Picked[], attached: readonly DraftFile[], onProgress: (doing: string) => void): Promise<Read> {
  const files: Attachment[] = [];
  const problems: Problem[] = [];
  const used: Used = {
    count: attached.length,
    textBytes: attached.reduce((total, file) => total + (file.kind === 'text' ? file.size : 0), 0),
    sentBytes: attached.reduce((total, file) => total + (file.kind === 'text' ? file.size : file.data.length), 0),
  };
  const left: string[] = [];
  for (const one of picked) {
    const name = cleanName(one.file.name);
    if (used.count === MAX_ATTACHMENTS) {
      left.push(name);
      continue;
    }
    onProgress(`Reading ${name}…`);
    const read = await readFile(one, name, onProgress);
    if ('summary' in read) {
      problems.push(read);
      continue;
    }
    const problem = overLimit(read, used);
    if (problem) {
      problems.push(problem);
      continue;
    }
    files.push(read);
    used.count += 1;
    used.textBytes += textSize(read);
    used.sentBytes += sentSize(read);
  }
  if (left.length > 0) {
    const names = listed(left.map((name) => `"${name}"`));
    problems.push(
      refusal(
        `You can attach up to ${MAX_ATTACHMENTS} files to one message, so ${names} ${left.length === 1 ? "wasn't" : "weren't"} attached.`,
        left.length === 1 ? 'Send it in another message.' : 'Send them in another message.',
      ),
    );
  }
  return { files, problems };
}

/** Says which limit this file would go past, if any. */
function overLimit(file: Attachment, used: Used): Problem | null {
  if (used.textBytes + textSize(file) > MAX_TEXT_BYTES) {
    const limit = `The limit is ${MAX_TEXT_BYTES / 1024} KB of text for one message, attached text files included.`;
    return used.textBytes === 0
      ? refusal(`"${file.name}" is too long to send.`, `${limit} Attach a shorter part of it.`)
      : refusal(`"${file.name}" would make this message too long.`, `${limit} Send it in another message, or attach a shorter part of it.`);
  }
  if (used.sentBytes + sentSize(file) > MAX_SENT_BYTES) {
    const limit = `The limit is ${MAX_SENT_BYTES / 1024 / 1024} MB for one message, and pictures count a third more than their file size.`;
    return used.sentBytes === 0
      ? refusal(`"${file.name}" is too big to send.`, `${limit} Attach a smaller file, or a screenshot of it.`)
      : refusal(`"${file.name}" would make this message too big to send.`, `${limit} Send it in another message.`);
  }
  return null;
}

/** In UTF-8, as the server counts it. */
function textSize(file: Attachment): number {
  return file.kind === 'text' ? encoder.encode(file.text).length : 0;
}

/** As it goes in the request: base64 makes a picture a third larger. */
function sentSize(file: Attachment): number {
  return file.kind === 'text' ? textSize(file) : file.data.length;
}

async function readFile({ file, isFolder }: Picked, name: string, onProgress: (doing: string) => void): Promise<Attachment | Problem> {
  if (isFolder) return refusal(`"${name}" is a folder.`, 'Attach the files in it instead.');
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return refusal(`SidePiper couldn't read "${name}".`, 'Check that the file is still there, then attach it again.');
  }
  const type = pictureTypeOf(bytes);
  if (type) return readPicture(bytes, type, name, onProgress);
  const other = otherKind(bytes, name);
  if (other) return other;
  const text = decodeText(bytes);
  if (text === null) return refusal(`"${name}" isn't a picture or text, so SidePiper can't attach it.`, ACCEPTED);
  if (/\.(png|jpe?g|gif|webp)$/i.test(name)) {
    return refusal(`"${name}" is named like a picture, but it isn't one, or it is damaged.`, 'Attach the picture again, or a screenshot of it.');
  }
  return { kind: 'text', name, text };
}

/**
 * Claude Code would pass on a damaged picture, and showing one small looks fine, so every picture is decoded in full.
 * A browser may still decode one that was cut off, so its structure is checked first.
 */
async function readPicture(bytes: Uint8Array, type: PictureType, name: string, onProgress: (doing: string) => void): Promise<Attachment | Problem> {
  const damaged = refusal(`"${name}" is damaged or cut off, so Claude can't look at it.`, 'Open it and save it again, or attach a screenshot of it.');
  if (!isWhole(bytes, type)) return damaged;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  } catch {
    return damaged;
  }
  try {
    const { width, height } = bitmap;
    if (Math.max(width, height) <= MAX_PICTURE_SIDE) return { kind: 'picture', name, type, data: toBase64(bytes) };
    onProgress(`Making ${name} smaller…`);
    const scale = MAX_PICTURE_SIDE / Math.max(width, height);
    const smaller = await shrink(bitmap, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    return { kind: 'picture', name, ...smaller };
  } catch {
    return refusal(`SidePiper couldn't make "${name}" smaller.`, 'Attach a screenshot of it instead, or a smaller copy of it.');
  } finally {
    bitmap.close();
  }
}

/** PNG is smaller for a screenshot, JPEG for a photo, so both are tried. */
async function shrink(bitmap: ImageBitmap, width: number, height: number): Promise<{ type: PictureType; data: string }> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  const png = await canvas.convertToBlob({ type: 'image/png' });
  // JPEG has no transparency, which would otherwise turn black.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
  const isJpegSmaller = jpeg.size < png.size;
  return { type: isJpegSmaller ? 'image/jpeg' : 'image/png', data: toBase64(new Uint8Array(await (isJpegSmaller ? jpeg : png).arrayBuffer())) };
}

/** Whether the file goes on to where its kind says it ends. */
function isWhole(bytes: Uint8Array, type: PictureType): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (type) {
    case 'image/png':
      return isWholePng(bytes, view);
    case 'image/jpeg':
      return isWholeJpeg(bytes, view);
    case 'image/gif':
      return isWholeGif(bytes);
    case 'image/webp':
      return bytes.length >= 8 + view.getUint32(4, true);
  }
}

/** Each chunk says how long it is, up to the last one. */
function isWholePng(bytes: Uint8Array, view: DataView): boolean {
  for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IEND') return true;
  }
  return false;
}

/** Segments say how long they are, and image data runs on to the next marker. The last marker says that it is the end. */
function isWholeJpeg(bytes: Uint8Array, view: DataView): boolean {
  const isRestart = (byte: number | undefined) => byte !== undefined && byte >= 0xd0 && byte <= 0xd7;
  let at = 2;
  while (at + 1 < bytes.length) {
    const marker = bytes[at + 1];
    if (bytes[at] !== 0xff) return false;
    if (marker === 0xd9) return true;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (isRestart(marker) || marker === 0x01) {
      at += 2;
      continue;
    }
    if (at + 4 > bytes.length) return false;
    at += 2 + view.getUint16(at + 2);
    if (marker !== 0xda) continue;
    // In image data, 0xff is followed by 0 or a restart marker, unless a marker begins there.
    while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && !isRestart(bytes[at + 1]))) at += 1;
  }
  return false;
}

/** Blocks after the header, each in parts that say how long they are, up to the one that ends the file. */
function isWholeGif(bytes: Uint8Array): boolean {
  const colours = (flags: number | undefined) => (flags !== undefined && (flags & 0x80) !== 0 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);
  let at = 13 + colours(bytes[10]);
  const skipParts = () => {
    while (at < bytes.length && bytes[at] !== 0) at += 1 + (bytes[at] ?? 0);
    at += 1;
  };
  while (at < bytes.length) {
    const block = bytes[at];
    if (block === 0x3b) return true;
    if (block === 0x21) {
      at += 2;
      skipParts();
    } else if (block === 0x2c) {
      // The image's own header, its colours and the size of its codes.
      at += 10 + colours(bytes[at + 9]) + 1;
      skipParts();
    } else {
      return false;
    }
  }
  return false;
}

/** Kinds people often try, recognised by how they start, so that the refusal can say what to do instead. */
function otherKind(bytes: Uint8Array, name: string): Problem | null {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  const cantAttach = (kind: string, instead: string) => refusal(`"${name}" is ${kind}, which SidePiper can't attach.`, `${ACCEPTED} ${instead}`);
  const copyIt = 'Take a screenshot of it, or copy its text into your message.';
  if (start.startsWith('%PDF-')) return cantAttach('a PDF', copyIt);
  if (start.startsWith('PK\x03\x04') || start.startsWith('\xd0\xcf\x11\xe0')) {
    if (/\.docx?$/i.test(name)) return cantAttach('a Word document', copyIt);
    if (/\.xlsx?$/i.test(name)) return cantAttach('an Excel workbook', copyIt);
    if (/\.pptx?$/i.test(name)) return cantAttach('a PowerPoint file', copyIt);
    if (start.startsWith('PK')) return cantAttach('a compressed folder', 'Attach the files in it instead.');
  }
  const photo = (kind: string) =>
    refusal(`"${name}" is ${kind}, which Claude can't look at.`, `${ACCEPTED} Save it as JPEG or PNG, or take a screenshot of it.`);
  if (/^ftyp(heic|heix|hevc|mif1|msf1)/.test(start.slice(4))) return photo('an iPhone photo in HEIC format');
  if (start.slice(4).startsWith('ftypavif')) return photo('an AVIF picture');
  if (start.startsWith('BM')) return photo('a BMP picture');
  if (start.startsWith('II*\0') || start.startsWith('MM\0*')) return photo('a TIFF picture');
  return null;
}

/**
 * Windows may save text as UTF-16, which starts with a mark saying so, or in its older Western code page, as Excel saves
 * CSV files. Letters of other languages may then come out wrong. Null if it isn't text.
 */
function decodeText(bytes: Uint8Array): string | null {
  const starts = (...expected: number[]) => expected.every((byte, index) => bytes[index] === byte);
  let text: string;
  if (starts(0xef, 0xbb, 0xbf)) text = new TextDecoder('utf-8').decode(bytes.subarray(3));
  else if (starts(0xff, 0xfe)) text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  else if (starts(0xfe, 0xff)) text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  else if (isUnmarkedUtf16(bytes, 1)) text = new TextDecoder('utf-16le').decode(bytes);
  else if (isUnmarkedUtf16(bytes, 0)) text = new TextDecoder('utf-16be').decode(bytes);
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  }
  return text.includes('\0') ? null : text;
}

/** English text in UTF-16 without the mark has a zero in every other byte, and only there. */
function isUnmarkedUtf16(bytes: Uint8Array, zeroAt: 0 | 1): boolean {
  const sample = bytes.subarray(0, 512);
  return bytes.length % 2 === 0 && sample.length > 0 && sample.every((byte, index) => (index % 2 === zeroAt) === (byte === 0));
}

function refusal(summary: string, nextStep: string): Problem {
  return { summary, nextStep, field: null };
}

/** "a, b and c". */
export function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/**
 * The name goes to Claude next to the file, in quotes. A quote or a line break in it could make what follows look like
 * the file itself, or like words from the system, and invisible characters could hide what it says.
 */
function cleanName(name: string): string {
  const clean = name.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"]/gu, '_').trim() || 'file';
  if (clean.length <= MAX_ATTACHMENT_NAME) return clean;
  // The end tells what kind of file it is, so it stays.
  const ending = /\.[^.]{1,10}$/.exec(clean)?.[0] ?? '';
  return cutAt(clean, MAX_ATTACHMENT_NAME - ending.length - 1) + '…' + ending;
}

/** Never in the middle of a letter that takes two code units. */
function cutAt(text: string, length: number): string {
  const cut = text.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

const encoder = new TextEncoder();

/** In parts, because a whole picture at once would be too many arguments for one call. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}
