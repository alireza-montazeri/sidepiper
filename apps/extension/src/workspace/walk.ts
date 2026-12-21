import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { blockedFolderReason, blockedReason } from './blockedFiles';
import { cantOpen, type ProjectPath } from './projectPath';

/**
 * Folders that programs make or fill, such as installed packages and built files. They can hold far more than the
 * project itself, so they are named but not opened unless Claude asks for one by its path.
 */
const MADE_BY_TOOLS = new Set([
  'node_modules',
  'bower_components',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.parcel-cache',
  'coverage',
  'venv',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.tox',
  'target',
  'vendor',
  '.gradle',
  '.idea',
]);

/** "unopened" comes after a folder that the system wouldn't open. */
export type EntryKind = 'file' | 'folder' | 'offLimits' | 'offLimitsFolder' | 'madeByTools' | 'link' | 'unopened';

export interface Entry extends ProjectPath {
  readonly kind: EntryKind;
}

/**
 * Every file and folder from the given folder down, one level at a time, so that the top of the project comes first.
 * Doesn't open links, folders that are off limits or folders made by tools.
 */
export async function* walk(start: ProjectPath): AsyncGenerator<Entry> {
  const folders = [start];
  for (let folder = folders.shift(); folder !== undefined; folder = folders.shift()) {
    let children;
    try {
      children = await readdir(folder.absolute, { withFileTypes: true });
    } catch (error) {
      if (folder === start) throw cantOpen(folder.relative, error);
      yield { ...folder, kind: 'unopened' };
      continue;
    }
    children.sort((a, b) => compareNames(a.name, b.name));
    for (const child of children) {
      const path = {
        absolute: join(folder.absolute, child.name),
        relative: folder.relative === '.' ? child.name : `${folder.relative}/${child.name}`,
      };
      let kind: EntryKind;
      if (child.isSymbolicLink()) kind = 'link';
      else if (child.isDirectory()) {
        if (blockedFolderReason(path.relative) !== null) kind = 'offLimitsFolder';
        else if (MADE_BY_TOOLS.has(child.name.toLowerCase())) kind = 'madeByTools';
        else kind = 'folder';
      } else if (child.isFile()) kind = blockedReason(path.relative) === null ? 'file' : 'offLimits';
      else continue;
      if (kind === 'folder') folders.push(path);
      yield { ...path, kind };
    }
  }
}

/** The same order on every system, upper and lower case together. */
function compareNames(a: string, b: string): number {
  const [lowerA, lowerB] = [a.toLowerCase(), b.toLowerCase()];
  if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}
