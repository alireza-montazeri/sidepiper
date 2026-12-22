import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { addFiles, canLinkFiles, linkFolder, openProject, openTools, shortNameOf } from './support/project';

const read = (path: string) => ({ tool: 'read_file', args: { path } });

test('a file in the project can be read, and .env is refused with what to do instead', async () => {
  const { tools } = await openProject({ 'index.html': '<h1>Photos</h1>', '.env': 'MARKER=pelican' });

  expect(await tools.run(read('index.html'))).toEqual({ text: expect.stringContaining('<h1>Photos</h1>') as string, isError: false });
  const refused = await tools.run(read('.env'));
  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(/\.env.*passwords.*ask the user/is);
  expect(refused.text).not.toContain('pelican');
});

/** Decision 3: files that usually hold passwords or keys, in different spellings and places. */
const SECRET_FILES = [
  '.ENV',
  '.Env.Local',
  'config/.env.production',
  'production.env',
  '.envrc',
  'secrets.json',
  'config/Secrets.yml',
  'credentials.json',
  'client_secret_12345.apps.googleusercontent.com.json',
  'service-account.json',
  'gcp/ServiceAccount-key.json',
  '.pgpass',
  '.npmrc',
  '.netrc',
  '_netrc',
  '.pypirc',
  '.git-credentials',
  '.my.cnf',
  '.htpasswd',
  '.vault-token',
  'kubeconfig',
  '.kube/config',
  '.docker/config.json',
  '.aws/credentials',
  '.ssh/config',
  'id_rsa',
  'keys/id_ed25519',
  'deploy/server.key',
  'cert.pem',
  'store.p12',
  'signing.pfx',
  'release.jks',
  'app.keystore',
  'passwords.kdbx',
  'putty.ppk',
  'terraform.tfstate',
  'infra/terraform.tfstate.backup',
  'prod.tfvars',
  'infra/prod.auto.tfvars.json',
  // Task 14.3, decision 2: more saved sign-ins, settings with passwords, and keys.
  '.yarnrc.yml',
  'packages/web/.yarnrc',
  '.pnpmrc',
  'wp-config.php',
  'site/wp-config.php',
  'api/local.settings.json',
  'appsettings.Production.json',
  'src/Api/appsettings.Staging.json',
  'deploy.secret',
  'ci/build.secrets',
  'auth.json',
  '.bash_history',
  'keys/release.asc',
  'private.gpg',
  'photos-app-firebase-adminsdk-x1y2z-0123456789.json',
  'config/serviceAccountKey-firebase-adminsdk.json',
  // Task 14a, finding 98: Cloudflare's local secrets, Ansible's vault password, VPN profiles, and the GitHub command's sign-in.
  '.dev.vars',
  'workers/api/.dev.vars.staging',
  '.vault_pass',
  'vpn/office.ovpn',
  '.secrets/token',
  'deploy/.Secrets/prod.txt',
  '.config/gh/hosts.yml',
  // Finding 126: sign-ins that Google's examples, Sentry and rclone save in the project.
  'token.json',
  'scripts/token.pickle',
  '.sentryclirc',
  'backup/rclone.conf',
  // Letters that macOS may take for others, because it ignores case the way Unicode does: "ſ" is "s", and the Kelvin sign is "k".
  '.ſſh/config',
  '.\u212Aube/config',
  'ſecrets.json',
];

test.each(SECRET_FILES)('"%s" is refused, and nothing of it is shown', async (path) => {
  const { tools } = await openProject({ [path]: 'MARKER=pelican' });

  const refused = await tools.run(read(path));

  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(/passwords or keys.*ask the user/is);
  expect(refused.text).not.toContain('pelican');
});

/** Ordinary files whose names come close. */
const READABLE_FILES = [
  '.env.example',
  '.env.sample',
  'config/.env.template',
  'example.env',
  'id_rsa.pub',
  'src/secrets.ts',
  'docs/keyboard-shortcuts.md',
  '.gitignore',
  '.github/workflows/check.yml',
  'terraform.tfvars.example',
  'settings.json',
  'environment.ts',
  // Close to the names of decision 2, and ordinary.
  'locales/en/auth.json',
  'src/auth.json',
  'appsettings.json',
  'appsettings.Development.json',
  'src/Api/appsettings.development.json',
  'Makefile',
  'package.json',
  'pyproject.toml',
  'yarn.lock',
  'src/firebase.ts',
  'docs/wp-config-guide.md',
  'local.settings.example.json',
  // Next to the names of finding 98, and ordinary: a folder named "secrets" is often code.
  'src/secrets/index.ts',
  'secrets/README.md',
  '.dev.vars.example',
  '.config/git/ignore',
  'docs/vault_pass.md',
  'design/tokens.json',
  'src/token.ts',
  'gradle.properties',
];

test.each(READABLE_FILES)('"%s" can be read', async (path) => {
  const { tools } = await openProject({ [path]: 'ordinary text' });

  expect(await tools.run(read(path))).toEqual({ text: expect.stringContaining('ordinary text') as string, isError: false });
});

test.each(['.git/config', '.GIT/config', 'src/../.git/config', '.git', '.gıt/config'])('"%s" in the .git folder is refused', async (path) => {
  const { tools } = await openProject({ '.git/config': '[remote] url = https://token-pelican@example.com', 'src/index.html': '' });

  const refused = await tools.run(read(path));

  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(/\.git folder.*ask the user/is);
  expect(refused.text).not.toContain('pelican');
});

test('a path that leads out of the project is refused, whether or not the file exists', async () => {
  const { tools, folder, around } = await openProject({ 'src/index.html': '' });
  await writeFile(join(around, 'outside.txt'), 'pelican');

  for (const path of ['../outside.txt', 'src/../../outside.txt', '..', '../nothing-here.txt', join(around, 'outside.txt'), join(folder, 'src', 'index.html')]) {
    const refused = await tools.run(read(path));
    expect(refused.isError, path).toBe(true);
    expect(refused.text, path).toMatch(/inside the project|relative to the project/i);
    expect(refused.text, path).not.toContain('pelican');
  }
});

test('a path written from the top of a drive or the system is refused with how to write it', async () => {
  const { tools } = await openProject({ 'src/index.html': 'pelican' });

  for (const path of ['/src/index.html', '\\src\\index.html', 'C:\\Windows\\win.ini', 'c:/Windows/win.ini', 'C:src\\index.html']) {
    const refused = await tools.run(read(path));
    expect(refused.isError, path).toBe(true);
    expect(refused.text, path).toMatch(/relative to the project folder, such as "src\/index.html"/i);
  }
});

test('a network path is refused from its text alone', async () => {
  const { tools } = await openProject({ 'src/index.html': '' });

  for (const path of ['\\\\server.invalid\\share\\file.txt', '//server.invalid/share/file.txt', '\\\\?\\UNC\\server.invalid\\share', '\\\\?\\C:\\Windows\\win.ini', '\\\\.\\pipe\\x', '//./pipe/x']) {
    const started = Date.now();
    const refused = await tools.run(read(path));
    expect(refused.isError, path).toBe(true);
    expect(refused.text, path).toMatch(/network or device path.*inside the project/i);
    // Asking Windows about a server that doesn't exist takes seconds.
    expect(Date.now() - started, path).toBeLessThan(500);
  }
});

/** Names that Windows reads as another file, as part of one, or as a device. Each is refused on every system. */
const WINDOWS_TRICKS = [
  'README.md::$DATA',
  '.env::$DATA',
  'README.md:hidden',
  'src:stream/index.html',
  '.env.',
  '.env ',
  '.env. .',
  'src./index.html',
  'CON',
  'nul',
  'con.txt',
  'src/aux.html',
  'COM1',
  'lpt9.log',
  'COM¹',
  'CONIN$',
  'ENV~1',
  'READ~1.MD',
  'src/INDEX~1.HTM',
];

test.each(WINDOWS_TRICKS)('"%s" is refused as a name that could stand for another file', async (path) => {
  const { tools } = await openProject({ 'README.md': 'pelican', '.env': 'pelican', 'src/index.html': 'pelican' });

  const refused = await tools.run(read(path));

  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(/exactly as list_files shows it/i);
  expect(refused.text).not.toContain('pelican');
});

test('a link to a folder outside the project is refused, and one to a folder inside is followed and judged where it leads', async () => {
  const { tools, folder, around } = await openProject({ 'src/index.html': '<h1>Photos</h1>', '.ssh/config': 'pelican' });
  await addFiles(around, { 'outside/notes.txt': 'pelican' });
  await linkFolder(join(around, 'outside'), join(folder, 'outside-link'));
  await linkFolder(join(folder, 'src'), join(folder, 'inside-link'));
  await linkFolder(join(folder, '.ssh'), join(folder, 'keys'));

  const outside = await tools.run(read('outside-link/notes.txt'));
  expect(outside.isError).toBe(true);
  expect(outside.text).toMatch(/leads out of the project folder through a link/i);
  expect(outside.text).not.toContain('pelican');
  expect(await tools.run(read('inside-link/index.html'))).toEqual({ text: expect.stringContaining('<h1>Photos</h1>') as string, isError: false });
  const secret = await tools.run(read('keys/config'));
  expect(secret.isError).toBe(true);
  expect(secret.text).toMatch(/\.ssh\/config.*passwords or keys/is);
});

test.skipIf(!(await canLinkFiles()))('a link to a file is judged by the file it leads to', async () => {
  const { tools, folder, around } = await openProject({ '.env': 'pelican' });
  await writeFile(join(around, 'outside.txt'), 'pelican');
  await symlink(join(folder, '.env'), join(folder, 'notes.txt'), 'file');
  await symlink(join(around, 'outside.txt'), join(folder, 'elsewhere.txt'), 'file');

  for (const path of ['notes.txt', 'elsewhere.txt']) {
    const refused = await tools.run(read(path));
    expect(refused.isError, path).toBe(true);
    expect(refused.text, path).not.toContain('pelican');
  }
});

test('a project opened through a link works as if it had been opened by its real name', async () => {
  const { folder, around } = await openProject({ 'index.html': '<h1>Photos</h1>', '.env': 'pelican' });
  await linkFolder(folder, join(around, 'project-link'));

  const { tools } = await openTools(join(around, 'project-link'));

  expect(await tools.run(read('index.html'))).toEqual({ text: expect.stringContaining('<h1>Photos</h1>') as string, isError: false });
  expect((await tools.run(read('.env'))).isError).toBe(true);
});

/** Made before the tests, because whether there is a short name decides whether the test runs. */
const projectWithShortName = await (async () => {
  if (process.platform !== 'win32') return null;
  const around = await mkdtemp(join(tmpdir(), 'sidepiper-project-'));
  afterAll(() => rm(around, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(around, 'my photo project');
  await addFiles(folder, { 'index.html': '<h1>Photos</h1>', '.env': 'pelican' });
  const short = shortNameOf(folder);
  return short === null ? null : { folder, short };
})();

test.runIf(projectWithShortName)('a project opened through its short Windows name works as if it had been opened by its real name', async () => {
  const { tools } = await openTools(projectWithShortName?.short ?? '');

  expect(await tools.run(read('index.html'))).toEqual({ text: expect.stringContaining('<h1>Photos</h1>') as string, isError: false });
  expect((await tools.run(read('.env'))).isError).toBe(true);
});
