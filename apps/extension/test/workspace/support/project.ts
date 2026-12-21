import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vitest';
import { WorkspaceTools, type WorkspaceToolsOptions } from '../../../src/workspace/workspaceTools';

/** A file's path in the project, with "/" between folders, and what it holds. */
export type Files = Readonly<Record<string, string | Uint8Array>>;

/** An empty folder that is deleted when the test ends. */
export async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'sidepiper-project-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

export async function addFiles(folder: string, files: Files): Promise<void> {
  for (const [path, contents] of Object.entries(files)) {
    const file = join(folder, ...path.split('/'));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
}

/** A project folder with these files, inside a folder of its own, so that a test can put files next to it too. */
export async function openProject(files: Files, options?: WorkspaceToolsOptions) {
  const around = await temporaryFolder();
  const folder = join(around, 'project');
  await mkdir(folder);
  await addFiles(folder, files);
  const tools = await WorkspaceTools.open(folder, options);
  return { tools, folder, around };
}

/** A link to a folder. Windows makes a junction, which needs no special rights. */
export async function linkFolder(target: string, link: string): Promise<void> {
  await symlink(target, link, 'junction');
}

/**
 * Whether this computer lets a test make a link to a file. Windows allows it only with Developer Mode or as an
 * administrator, and a test that needs one is skipped by name without it.
 */
export async function canLinkFiles(): Promise<boolean> {
  const folder = await mkdtemp(join(tmpdir(), 'sidepiper-link-'));
  try {
    await writeFile(join(folder, 'target'), '');
    await symlink(join(folder, 'target'), join(folder, 'link'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * The short name Windows keeps for a path, such as "MYPROJ~1" for "my project", for older programs. Null if there is
 * none: other systems have none, and a Windows drive may be set not to make them.
 */
export function shortNameOf(path: string): string | null {
  if (process.platform !== 'win32') return null;
  const command = `"for %I in ("${path}") do @echo %~sI"`;
  const short = spawnSync('cmd.exe', ['/d', '/s', '/c', command], { windowsVerbatimArguments: true, encoding: 'utf8' }).stdout.trim();
  return short.toLowerCase() === path.toLowerCase() ? null : short;
}

/** Whether this test runs as root on Linux or macOS, which may open any file, so that a test of a locked file can't work. */
export const isRoot = process.getuid?.() === 0;

/** Makes the system refuse to open the file or folder until the test ends. */
export async function lockFile(file: string): Promise<void> {
  if (process.platform === 'win32') {
    const user = userInfo().username;
    runOrFail('icacls', [file, '/deny', `${user}:(R)`]);
    onTestFinished(() => {
      runOrFail('icacls', [file, '/remove:d', user]);
    });
  } else {
    const { mode } = await stat(file);
    await chmod(file, 0o000);
    onTestFinished(() => chmod(file, mode));
  }
}

function runOrFail(program: string, args: string[]): void {
  const { status, stderr } = spawnSync(program, args, { encoding: 'utf8' });
  if (status !== 0) throw new Error(`${program} failed: ${stderr}`);
}
