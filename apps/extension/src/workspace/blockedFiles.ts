/**
 * Which files of a project Claude may not read (decision 3 of the Task 8 plan). The panel uses this too, to warn before
 * such a file is attached by hand, so nothing from Node.js or VS Code belongs here.
 */

import { spelling } from './spelling';

/** Why a path is off limits. */
export type Blocked = 'git' | 'secret';

/** Every file in these folders is a sign-in, a key or a cloud account's settings. */
const SECRET_FOLDERS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.docker', '.kube', 'gcloud', '.secrets']);

/** The same for folders in other folders: the GitHub command keeps its sign-in in ".config/gh". */
const NESTED_SECRET_FOLDERS = ['.config/gh'];

/** Saved sign-ins of tools, and other files that hold nothing but passwords. */
const SECRET_NAMES = new Set([
  '.envrc',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.pgpass',
  '.git-credentials',
  '.dockercfg',
  '.my.cnf',
  '.htpasswd',
  '.vault-token',
  '.boto',
  '.s3cfg',
  '.terraformrc',
  'terraform.rc',
  // Package managers keep their tokens here, as npm does in ".npmrc".
  '.yarnrc',
  '.yarnrc.yml',
  '.pnpmrc',
  // The database password of a WordPress site, and the connection strings of an Azure Functions project.
  'wp-config.php',
  'local.settings.json',
  // What was typed in a shell, passwords given as arguments included.
  '.bash_history',
  // The password that opens Ansible's vault.
  '.vault_pass',
  // Google's examples keep the user's sign-in here, beside "credentials.json".
  'token.json',
  'token.pickle',
  '.sentryclirc',
  'rclone.conf',
]);

/** Private keys and the files that keep them. */
const KEY_EXTENSIONS = new Set(['pem', 'key', 'p8', 'p12', 'pfx', 'jks', 'keystore', 'kdbx', 'ppk', 'asc', 'gpg', 'secret', 'secrets', 'ovpn']);

/** A file named after credentials is only taken for one if it holds data, not code such as "secrets.ts". */
const DATA_EXTENSIONS = new Set(['', 'json', 'yaml', 'yml', 'toml', 'ini', 'txt', 'xml', 'conf', 'cfg', 'config', 'properties', 'env', 'enc', 'plist', 'cnf']);

/** A part of a name that says the file only shows what the real one looks like, as in ".env.example". */
const EXAMPLE_PARTS = new Set(['example', 'examples', 'sample', 'samples', 'template', 'templates', 'dist', 'default', 'defaults']);

/**
 * Null if Claude may read it. The path is relative to the project, with "/" between folders. Every spelling that a system
 * may take for the same name counts the same.
 */
export function blockedReason(path: string): Blocked | null {
  const parts = spelling(path).split('/');
  if (parts.includes('.git')) return 'git';
  const name = parts.pop() ?? '';
  if (parts.some((folder) => SECRET_FOLDERS.has(folder))) return 'secret';
  if (NESTED_SECRET_FOLDERS.some((nested) => `/${parts.join('/')}/`.includes(`/${nested}/`))) return 'secret';
  // Composer keeps its tokens in "auth.json" next to "composer.json". Deeper down it is usually a translation or a form.
  if (parts.length === 0 && name === 'auth.json') return 'secret';
  return isSecretName(name) ? 'secret' : null;
}

/** The same for a folder: whether everything in it is off limits. */
export function blockedFolderReason(path: string): Blocked | null {
  return blockedReason(`${path}/`);
}

function isSecretName(name: string): boolean {
  if (SECRET_NAMES.has(name) || /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/.test(name) || name.startsWith('kubeconfig')) return true;
  const dotted = name.split('.');
  const extension = dotted.length > 1 ? (dotted.at(-1) ?? '') : '';
  if (KEY_EXTENSIONS.has(extension)) return true;
  if (dotted.some((part) => EXAMPLE_PARTS.has(part))) return false;
  if (name === '.env' || name.startsWith('.env.') || name.startsWith('.env-') || name.endsWith('.env')) return true;
  // Cloudflare's tools read the secrets for a worker on this computer from these, as others do from ".env".
  if (name === '.dev.vars' || name.startsWith('.dev.vars.')) return true;
  if (/\.(tfstate|tfvars)(\.|$)/.test(name)) return true;
  // .NET keeps the settings of each place it runs in its own file. Only the one for the developer's own computer is ordinary.
  if (/^appsettings\..+\.json$/.test(name) && name !== 'appsettings.development.json') return true;
  if (name.includes('firebase-adminsdk') && DATA_EXTENSIONS.has(extension)) return true;
  return /credential|secret|service[-_.]?account/.test(name) && DATA_EXTENSIONS.has(extension);
}
