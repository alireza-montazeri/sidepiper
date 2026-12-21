import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Changes, type NewChange } from '../../../src/workspace/changes';
import { addFiles, temporaryFolder, type Files } from './project';

/** A project with these files, and an empty folder where VS Code would keep things for it. */
export async function openChanges(files: Files) {
  const around = await temporaryFolder();
  const root = join(around, 'project');
  const storage = join(around, 'storage');
  await mkdir(root);
  await addFiles(root, files);
  return { around, root, storage, changes: await Changes.open(storage), conversation: randomUUID() };
}

/** Changes one file as Claude's tools do. Null deletes it. */
export async function change(
  changes: Changes,
  to: Pick<NewChange, 'root' | 'path' | 'conversation'> & Partial<Pick<NewChange, 'check' | 'call' | 'newFolders'>> & { readonly after: string | Uint8Array | null },
): Promise<void> {
  const file = join(to.root, ...to.path.split('/'));
  await changes.exclusively(async () => {
    const before = await readFile(file).then(async (bytes) => ({ bytes, mode: (await stat(file)).mode }), () => null);
    const after = to.after === null ? null : Buffer.from(to.after);
    await changes.make({ call: randomUUID(), check: () => Promise.resolve(), newFolders: [], ...to, before, after });
  });
}

/** Every file in a folder, by its path with "/" between folders, and what it holds. Folders and links hold nothing here. */
export async function contentsOf(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const found: [string, string][] = [];
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    const name = path.slice(folder.length + 1).replaceAll('\\', '/');
    found.push(entry.isFile() ? [name, (await readFile(path)).toString('base64')] : [`${name}${entry.isDirectory() ? '/' : ' (link)'}`, '']);
  }
  return Object.fromEntries(found.sort(([a], [b]) => (a < b ? -1 : 1)));
}
