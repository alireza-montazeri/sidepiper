import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AccessKeySchema } from '@sidepiper/protocol';
import { reasonOf, replaceFile } from './sessions/sessionFile';
import { StartupError } from './startupError';

const CHECK_FOLDER = 'Check that this user owns that file and folder, or choose another folder with --data.';

/** Reads the key that every request must carry. The first start creates it. */
export function loadAccessKey(dataDir: string): string {
  const file = keyFile(dataDir);
  let contents: string;
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    createKeyOnce(file);
    closeToOthers(file);
    contents = readFileSync(file, 'utf8');
  } catch (error) {
    throw new StartupError(`Couldn't open the access key at ${file} (${reasonOf(error)}). ${CHECK_FOLDER}`);
  }

  const key = AccessKeySchema.safeParse(contents.trim());
  // Never replaced without asking: a new key would cut off whoever entered the old one, with no sign of why.
  if (!key.success) {
    throw new StartupError(
      `The access key in ${file} is damaged, so SidePiper didn't start. Restore that file from a backup. Or delete it, or use --new-key, to get a new key. ` +
        'VS Code reads a new key through SSH, or asks for it.',
    );
  }
  return key.data;
}

/** Replaces the key, a damaged one included. A server that is running takes the old one until it is started again. */
export function replaceAccessKey(dataDir: string): string {
  const file = keyFile(dataDir);
  const key = newKey();
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    // A crash halfway leaves the old key whole.
    replaceFile(file, `${key}\n`);
  } catch (error) {
    throw new StartupError(`Couldn't save a new access key at ${file} (${reasonOf(error)}), so the old one stays. ${CHECK_FOLDER}`);
  }
  return key;
}

function keyFile(dataDir: string): string {
  return join(dataDir, 'access-key');
}

function newKey(): string {
  return randomBytes(32).toString('base64url');
}

function createKeyOnce(file: string): void {
  try {
    writeFileSync(file, `${newKey()}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

/** Does nothing on Windows, where a file has its folder's permissions. */
function closeToOthers(file: string): void {
  const othersCanOpen = (statSync(file).mode & 0o077) !== 0;
  if (othersCanOpen) chmodSync(file, 0o600);
}
