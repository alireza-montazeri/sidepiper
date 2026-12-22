import { spelling } from './spelling';

/**
 * Files that an editor, Git, an AI tool or an automatic check reads by itself, and that can make it run something. SidePiper
 * asks before every change to one, wherever it is in the project. No such list is ever complete. "package.json" isn't in
 * it, because what it holds runs only when someone runs it.
 */

/** Everything in a folder with one of these names, at any depth. */
const FOLDERS = new Set([
  // Settings of editors.
  '.vscode', '.vscode-insiders', '.idea', '.fleet', '.zed', '.vs', '.devcontainer',
  // Settings of AI tools.
  '.claude', '.cursor', '.windsurf', '.gemini', '.codex', '.continue', '.clinerules', '.roo', '.kiro', '.amazonq',
  // Git hooks.
  '.husky', '.githooks', '.git-hooks', '.lefthook',
  // Automatic checks. Of GitHub's own folder only the parts below count.
  '.circleci', '.buildkite', '.woodpecker', '.gitlab',
  // Code of others, which nobody looks at again.
  'node_modules', 'bower_components', '.yarn', '.pnpm-store', '.venv', 'venv', 'site-packages', 'vendor', 'pods', '.cargo', '.bundle',
]);

/** Folders in other folders. */
const NESTED_FOLDERS = ['.github/workflows', '.github/actions', '.github/instructions', '.github/prompts', '.github/agents', '.github/chatmodes'];

/** Files in a folder whose other files are ordinary. */
const NESTED_FILES = ['.github/copilot-instructions.md'];

const NAMES = new Set([
  '.mcp.json', '.devcontainer.json',
  // Git runs what these name. A folder with a "HEAD" and a few others counts as a repository of its own.
  '.gitattributes', '.gitmodules', '.gitconfig', 'head',
  // Tools that run on every commit.
  '.pre-commit-config.yaml', '.pre-commit-config.yml',
  // pnpm runs this on every install, and mise runs the tasks and hooks in its settings when the folder is entered.
  '.pnpmfile.cjs', 'mise.toml', '.mise.toml', 'mise.local.toml', '.mise.local.toml',
  // AI tools follow these by themselves, Claude in SidePiper included (D-58), and may run what they say.
  'claude.md', 'claude.local.md', 'agents.md', 'agent.md', 'gemini.md', '.cursorrules', '.windsurfrules', '.clinerules', '.roorules', '.aider.conf.yml',
  // Python runs these as it starts, wherever they are on its path.
  'sitecustomize.py', 'usercustomize.py',
  // Automatic checks.
  '.gitlab-ci.yml', '.travis.yml', 'azure-pipelines.yml', 'appveyor.yml', '.appveyor.yml', 'bitbucket-pipelines.yml', '.drone.yml', 'jenkinsfile',
  // Editors run these to find out about a project.
  'conftest.py', 'setup.py', 'build.rs', 'cmakelists.txt', 'directory.build.props', 'directory.build.targets',
  // Git runs a file with one of these names, if it is in the folder for hooks.
  'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase',
  'post-checkout', 'post-merge', 'pre-push', 'post-rewrite', 'fsmonitor-watchman',
]);

const PATTERNS = [
  /\.code-workspace$/,
  /^\.?lefthook(-local)?\.(ya?ml|toml|json)$/,
  // Settings that are code, such as "eslint.config.js" or ".prettierrc.cjs", and those of tools that load more code by name.
  /\.config\.[cm]?[jt]s$/,
  /^\..+rc\.[cm]?[jt]s$/,
  /^\.(eslintrc|prettierrc|stylelintrc|huskyrc|lintstagedrc)(\.|$)/,
  /\.gradle(\.kts)?$/,
  /\.(cs|fs|vb)proj$/,
];

/**
 * The path is relative to the project, with "/" between folders and after following links. Every spelling that a system
 * may take for the same name counts the same.
 */
export function canMakeSomethingRun(path: string): boolean {
  const parts = spelling(path).split('/');
  const name = parts.pop() ?? '';
  if (parts.some((folder) => FOLDERS.has(folder))) return true;
  const folders = `/${parts.join('/')}/`;
  const file = `${folders}${name}`;
  return (
    NESTED_FOLDERS.some((nested) => folders.includes(`/${nested}/`)) ||
    NESTED_FILES.some((nested) => file.endsWith(`/${nested}`)) ||
    NAMES.has(name) ||
    PATTERNS.some((pattern) => pattern.test(name))
  );
}
