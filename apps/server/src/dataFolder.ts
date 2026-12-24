import { chmodSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { reasonOf } from './sessions/sessionFile';

/** What SidePiper keeps in its data folder. A folder that holds more may be the owner's home, which isn't SidePiper's to change. */
const OWN_ENTRIES = new Set(['access-key', 'access-key.new', 'sessions', 'skills']);

/**
 * Closes the data folder to other users if they could open it, as when it was made by hand. Its files are closed to
 * them anyway, but they could see the names of the conversations. Only a folder of SidePiper's own is changed: one this
 * user owns that holds nothing else. Does nothing on Windows, where a folder's permissions work differently.
 */
export function closeDataFolder(dataDir: string): void {
  if (process.platform === 'win32') return;
  try {
    closeIfOpen(dataDir, readdirSync(dataDir).every((name) => OWN_ENTRIES.has(name)));
    const sessions = join(dataDir, 'sessions');
    if (existsSync(sessions)) closeIfOpen(sessions, true);
  } catch (error) {
    console.warn(`Couldn't check who may open ${dataDir} (${reasonOf(error)}). Check that only this user can, for example with "ls -ld".`);
  }
}

function closeIfOpen(folder: string, holdsOnlyOurs: boolean): void {
  const { mode, uid } = statSync(folder);
  const permissions = mode & 0o777;
  if ((permissions & 0o077) === 0) return;
  if (holdsOnlyOurs && uid === process.getuid?.()) {
    chmodSync(folder, 0o700);
    console.warn(`${folder} could be opened by other users of this computer, so SidePiper closed it to them (${permissions.toString(8)} is now 700).`);
    return;
  }
  console.warn(
    `${folder} can be opened by other users of this computer, and what is in it is not only SidePiper's, so SidePiper left it as it is. ` +
      `Run "chmod 700 ${folder}", or choose a folder of its own with --data.`,
  );
}
