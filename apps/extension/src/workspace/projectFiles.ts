import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, chmod, lstat, open, realpath, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

/** What a file held at one moment, and which of its users may open or run it. */
export interface FileVersion {
  readonly bytes: Uint8Array;
  readonly mode: number;
}

export function hashOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Pieces of a file that is read to be compared, so that one of any size takes little memory. */
const PIECE_BYTES = 1024 * 1024;

/** The same as hashOf for what the file holds now, read in pieces, because another program may have made it of any size. */
export async function hashOfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const piece of createReadStream(file, { highWaterMark: PIECE_BYTES })) hash.update(piece as Buffer);
  return hash.digest('hex');
}

/** The same for every spelling of one path. Windows and macOS usually ignore upper and lower case, Linux doesn't. */
export function fileKey(path: string): string {
  return process.platform === 'win32' || process.platform === 'darwin' ? path.normalize('NFC').toLowerCase() : path;
}

export function codeOf(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : null;
}

export function isMissing(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes(codeOf(error) ?? '');
}

/** On Windows this is what "read-only" says. Everything else shows when the file is changed. */
export function mayWrite(file: string): Promise<boolean> {
  return access(file, constants.W_OK).then(() => true, () => false);
}

/** The path on this computer, from one with "/" between folders. */
export function placeOf(root: string, path: string): string {
  return join(root, ...path.split('/'));
}

/** Whether a path that had no links in it still has none. A folder can be swapped for a link that leads anywhere. */
export async function isWithoutLinks(path: string): Promise<boolean> {
  try {
    return fileKey(await realpath(path)) === fileKey(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
    // A link that leads nowhere is still a link.
    const isLink = await lstat(path).then((found) => found.isSymbolicLink(), () => false);
    return !isLink && dirname(path) !== path && isWithoutLinks(dirname(path));
  }
}

/**
 * Writes the new contents next to the file and then puts them in its place in one go, so that a crash never leaves half
 * a file. Whatever "check" throws stops it at the last moment, and then nothing has changed.
 */
export async function replaceFile(
  file: string,
  { bytes, mode }: { readonly bytes: Uint8Array; readonly mode: number | null },
  { temporary, check }: { readonly temporary: string; readonly check: () => Promise<void> },
): Promise<void> {
  try {
    // Made with the permissions of the file it replaces, before anything is in it, so that the new contents of a private
    // file are never open to others, not even for a moment. A new file gets this computer's usual permissions, which it
    // has once it is in place anyway.
    const handle = await open(temporary, 'wx', mode === null ? 0o666 : mode & 0o777);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Exactly, because what this computer takes away from new files by default may differ.
    if (mode !== null) await chmod(temporary, mode & 0o7777);
    await whenFree(async () => {
      await check();
      await rename(temporary, file);
    });
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** The same for a file that has to go. */
export async function removeFile(file: string, check: () => Promise<void>): Promise<void> {
  await whenFree(async () => {
    await check();
    await unlink(file);
  });
}

/** Virus scanners, search and sync tools on Windows hold a file for a moment after it changes, and nothing can take its place then. */
export async function whenFree(work: () => Promise<void>): Promise<void> {
  for (const pause of process.platform === 'win32' ? [20, 50, 100, 200, 400] : []) {
    try {
      await work();
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(error) ?? '')) throw error;
      await wait(pause);
    }
  }
  await work();
}

/** Next to the file, because putting it in place in one go only works on the same drive. */
export function temporaryFor(file: string, id: string = randomUUID()): string {
  return join(dirname(file), `.sidepiper-${id}.tmp`);
}

/** Leaves a folder that isn't empty, or that is gone. */
export async function removeIfEmpty(folder: string): Promise<void> {
  try {
    if (await isWithoutLinks(folder)) await rmdir(folder);
  } catch {
    // Somebody uses it, so it stays.
  }
}
