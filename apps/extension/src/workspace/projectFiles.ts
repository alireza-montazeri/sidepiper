import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, open, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** What a file held at one moment, and which of its users may open or run it. */
export interface FileVersion {
  readonly bytes: Uint8Array;
  readonly mode: number;
}

export function hashOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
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
    const handle = await open(temporary, 'wx', 0o666);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (mode !== null) await chmod(temporary, mode & 0o7777);
    await check();
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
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
