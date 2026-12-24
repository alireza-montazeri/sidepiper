/**
 * The licences of other people's code inside a built program. The build puts that code into one file, so its licences have
 * to be handed out with it. They are read from the installed packages, so a new dependency can't be forgotten.
 * Only "dependencies" are followed: what a package calls optional or a peer has to be a dependency of ours to be built in.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');

interface Package {
  name: string;
  version?: string;
  dependencies?: Record<string, string>;
}

/** The licence of every package that the program in this folder depends on, also through another package. */
export function licencesOf(program: string): string {
  const found = new Map<string, string>();
  const visited = new Set<string>();
  const visit = (folder: string): void => {
    if (visited.has(folder)) return;
    visited.add(folder);
    const { dependencies = {} } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Package;
    for (const name of Object.keys(dependencies)) {
      // npm puts a package beside its user only when another version of it is already in the main folder.
      const beside = join(folder, 'node_modules', name);
      const installed = existsSync(beside) ? beside : join(ROOT, 'node_modules', name);
      if (!name.startsWith('@sidepiper/') && !found.has(name)) found.set(name, licenceOf(installed));
      visit(installed);
    }
  };
  visit(join(ROOT, program));
  const parts = [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, text]) => text);
  return ['SidePiper contains the packages below. Each has its own licence.\n', ...parts].join(`\n${'='.repeat(80)}\n\n`);
}

function licenceOf(folder: string): string {
  const { name, version = '' } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Package;
  const file = readdirSync(folder).find((entry) => /^licen[cs]e(\.(md|txt))?$/i.test(entry));
  if (file === undefined) throw new Error(`${name} has no licence file. See what its licence asks for before it ships.`);
  return `${name} ${version}\n\n${readFileSync(join(folder, file), 'utf8').replaceAll('\r\n', '\n').trim()}\n`;
}
