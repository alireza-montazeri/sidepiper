/**
 * Makes the package for the server: one archive that holds everything install.sh needs, and the setup.sh that belongs to
 * it. Run it after the build.
 *
 * It runs on Windows too, so it writes the archive itself: Windows has no Linux file permissions to pass on, and an editor
 * there may have changed the line endings of a script, which Linux then can't run.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { licencesOf } from '../../scripts/licences.ts';

const HERE = import.meta.dirname;
const BLOCK = 512;

/** The same for every package, so that the same code always gives the same package. */
const FILE_TIME = Date.UTC(2026, 0, 1) / 1000;

const { version } = JSON.parse(readFileSync(join(HERE, '../extension/package.json'), 'utf8')) as { version: string };
const name = `sidepiper-server-${version}`;

const files = new Map([
  ['sidepiper-server.mjs', readFileSync(join(HERE, 'dist/sidepiper-server.mjs'))],
  ['VERSION', Buffer.from(`${version}\n`)],
  ['LICENSE', Buffer.from(readFileSync(join(HERE, '../../LICENSE'), 'utf8').replaceAll('\r\n', '\n'))],
  ['THIRD-PARTY-LICENSES.txt', Buffer.from(licencesOf('apps/server'))],
]);
for (const entry of readdirSync(join(HERE, 'install'), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  files.set(path.slice(join(HERE, 'install').length + 1).replaceAll('\\', '/'), Buffer.from(text));
}
const checksums = [...files].map(([path, contents]) => `${sha256(contents)}  ${path}\n`);
files.set('SHA256SUMS', Buffer.from(checksums.sort().join('')));

const entries = [...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, contents]) => archived(`${name}/${path}`, contents));
const file = join(HERE, `${name}.tar.gz`);
// An archive ends with two empty blocks.
const archive = gzipSync(Buffer.concat([...entries, Buffer.alloc(2 * BLOCK)]), { level: 9 });
writeFileSync(file, archive);
// Sets up a server from the start. It is in the release beside the package, and accepts no other one.
const setup = readFileSync(join(HERE, 'setup.sh'), 'utf8').replaceAll('\r\n', '\n');
writeFileSync(join(HERE, 'dist/setup.sh'), setup.replace('@VERSION@', version).replace('@CHECKSUM@', sha256(archive)));
console.log(`Packaged: ${file} (${files.size} files)`);

function sha256(contents: Buffer): string {
  return createHash('sha256').update(contents).digest('hex');
}

/** One file in the "ustar" format, which every Linux can read. */
function archived(path: string, contents: Buffer): Buffer {
  if (path.length > 99) throw new Error(`This name is too long for the package: ${path}`);
  const header = Buffer.alloc(BLOCK);
  const octal = (value: number, length: number) => `${value.toString(8).padStart(length - 1, '0')}\0`;
  header.write(path, 0);
  header.write(octal(0o644, 8), 100);
  header.write(octal(0, 8), 108); // Belongs to root, if root unpacks it.
  header.write(octal(0, 8), 116);
  header.write(octal(contents.length, 12), 124);
  header.write(octal(FILE_TIME, 12), 136);
  header.write('        ', 148); // The checksum counts as spaces while it is worked out.
  header.write('0', 156); // An ordinary file.
  header.write('ustar\0' + '00', 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  const padding = Buffer.alloc((BLOCK - (contents.length % BLOCK)) % BLOCK);
  return Buffer.concat([header, contents, padding]);
}
