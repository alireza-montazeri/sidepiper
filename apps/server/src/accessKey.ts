import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AccessKeySchema } from '@sidepiper/protocol';
import { StartupError } from './startupError';

/** Reads the key that every request must carry. The first start creates it. */
export function loadAccessKey(dataDir: string): string {
  const file = join(dataDir, 'access-key');
  let contents: string;
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    createKeyOnce(file);
    closeToOthers(file);
    contents = readFileSync(file, 'utf8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new StartupError(
      `Couldn't open the access key at ${file} (${reason}). Check that this user owns that file and folder, or choose another folder with --data.`,
    );
  }

  const key = AccessKeySchema.safeParse(contents.trim());
  // Never replaced without asking: a new key would cut off every computer, with no sign of why.
  if (!key.success) {
    throw new StartupError(
      `The access key in ${file} is damaged, so SidePiper didn't start. Restore that file from a backup, or delete it to get a new key. ` +
        'With a new key, every computer has to enter it again.',
    );
  }
  return key.data;
}

function createKeyOnce(file: string): void {
  try {
    writeFileSync(file, `${randomBytes(32).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

/** Does nothing on Windows, where a file has its folder's permissions. */
function closeToOthers(file: string): void {
  const othersCanOpen = (statSync(file).mode & 0o077) !== 0;
  if (othersCanOpen) chmodSync(file, 0o600);
}
