/** Puts the texts that ship with the extension beside its package.json, where vsce looks for them. Git ignores the copies. */
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { licencesOf } from './licences.ts';

const ROOT = join(import.meta.dirname, '..');
const EXTENSION = join(ROOT, 'apps/extension');

for (const file of ['LICENSE', 'CHANGELOG.md']) copyFileSync(join(ROOT, file), join(EXTENSION, file));
writeFileSync(join(EXTENSION, 'THIRD-PARTY-LICENSES.txt'), licencesOf('apps/extension'));
