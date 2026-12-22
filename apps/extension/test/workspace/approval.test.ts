import { writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { Approve } from '../../src/workspace/workspaceTools';
import { contentsOf } from './support/changes';
import { linkFolder, openProject, type Files } from './support/project';

const write = (path: string, content = 'new') => ({ tool: 'write_file', args: { path, content } });
const remove = (path: string) => ({ tool: 'delete_file', args: { path } });
const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
const NOTHING_DONE = expect.stringMatching(/nothing was changed/i) as string;

/** A project whose user answers each question as the test says. */
async function openWithUser(files: Files, answer: Approve, options?: Parameters<typeof openProject>[1]) {
  const approve = vi.fn(answer);
  const project = await openProject(files, { approve, ...options });
  return { ...project, approve, before: await contentsOf(project.folder) };
}

const YES: Approve = () => Promise.resolve(true);
const NO: Approve = () => Promise.resolve(false);

test('a file is deleted only after a yes, which the user gives for exactly this file, and its original is kept as it was', async () => {
  const { tools, approve, folder, changes, conversation } = await openWithUser({ 'a.txt': 'one\ntwo', 'img/photo.png': PICTURE }, YES);

  expect(await tools.run(remove('img\\photo.png'))).toEqual({ text: 'Deleted img/photo.png.', isError: false, outcome: 'deleted' });

  expect(approve).toHaveBeenCalledOnce();
  expect(approve.mock.calls[0]?.[0]).toMatchObject({ path: 'img/photo.png', kind: 'delete', why: 'delete', before: Buffer.from(PICTURE), after: null });
  expect(await readdir(join(folder, 'img'))).toEqual([]);
  expect(await changes.original(conversation, { root: folder, path: 'img/photo.png' })).toEqual(Buffer.from(PICTURE));
  expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('one\ntwo');
});

test('after a no nothing is changed, and Claude is told that this is final', async () => {
  const { tools, folder, before, changes, conversation } = await openWithUser({ 'a.txt': 'one' }, NO);

  expect(await tools.run(remove('a.txt'))).toEqual({
    text: expect.stringMatching(/user said no.*don't try it again.*another way.*ask the user/is) as string,
    isError: true,
    outcome: 'declined',
  });

  expect(await contentsOf(folder)).toEqual(before);
  expect(changes.list(conversation)).toEqual([]);
});

test.each([
  '.vscode/tasks.json', 'packages/web/.vscode/settings.json', '.VSCode/launch.json', '.idea/workspace.xml', '.devcontainer/devcontainer.json', '.devcontainer.json',
  '.claude/settings.json', 'apps/.mcp.json', 'photos.code-workspace', '.cursor/mcp.json', '.githooks/pre-commit', 'scripts/post-checkout', '.husky/_/run', 'lefthook.yml',
  '.lefthook.toml', '.pre-commit-config.yaml', '.lintstagedrc.json', '.gitattributes', 'docs/.gitattributes', '.gitmodules', '.github/workflows/check.yml', '.gitlab-ci.yml', '.circleci/config.yml',
  'eslint.config.js', 'packages/web/eslint.config.mts', '.eslintrc.json', '.prettierrc', 'prettier.config.cjs', 'vite.config.ts', 'tailwind.config.js',
  'node_modules/left-pad/index.js', 'packages/web/node_modules/.bin/run', '.venv/lib/site.py', 'vendor/autoload.php', 'conftest.py', 'build.rs', 'app/build.gradle.kts', 'tools/HEAD',
  // The same under spellings that a system may take for them.
  '.vſcode/tasks.json',
  // Task 14.3, decision 3: what pnpm and mise run by themselves, and what AI tools follow by themselves.
  '.pnpmfile.cjs', 'mise.toml', '.mise.toml', 'CLAUDE.md', 'packages/web/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'GEMINI.md', '.cursorrules',
  '.github/copilot-instructions.md',
  // Task 14a, finding 97: more instructions that AI tools follow by themselves, and files that Python runs as it starts.
  '.github/instructions/web.instructions.md', '.github/prompts/release.prompt.md', '.github/agents/reviewer.md', '.github/chatmodes/plan.chatmode.md',
  'AGENT.md', '.clinerules', '.clinerules/style.md', '.roo/rules/web.md', '.roorules', '.kiro/steering/product.md', '.amazonq/rules/style.md',
  '.aider.conf.yml', 'sitecustomize.py', 'lib/usercustomize.py', '.ROO/mcp.json',
])('%s always asks, because it can make something run', async (path) => {
  const { tools, approve, folder, before } = await openWithUser({ 'a.txt': '' }, NO);

  expect(await tools.run(write(path))).toMatchObject({ outcome: 'declined' });

  expect(approve.mock.calls[0]?.[0]).toMatchObject({ kind: 'create', why: 'runs', before: null, after: Buffer.from('new') });
  expect(await contentsOf(folder)).toEqual(before);
});

test.each(['index.html', 'package.json', 'src/hooks/useTheme.ts', 'config.js', 'src/config/site.js', '.github/ISSUE_TEMPLATE.md', 'vscode/readme.md', 'tsconfig.json', 'header.html', '.gitignore',
  // They do nothing until someone runs a tool, as package.json does.
  'Makefile', 'justfile', 'pyproject.toml', 'tox.ini', '.tool-versions', 'README.md', 'docs/agents-overview.md', '.github/pull_request_template.md',
  // Next to the files of finding 97, and ordinary.
  '.github/ISSUE_TEMPLATE/bug.md', 'docs/agents/readme.md', 'src/prompts/welcome.md', 'roo/notes.md', 'src/customize.py', '.aider.chat.history.md'])(
  '%s is changed without a question',
  async (path) => {
    const { tools, approve } = await openWithUser({}, NO);

    expect(await tools.run(write(path))).toMatchObject({ isError: false, outcome: 'created' });
    expect(approve).not.toHaveBeenCalled();
  },
);

test('a link to a folder that always asks does not get around the question', async () => {
  const { tools, folder } = await openWithUser({ '.vscode/settings.json': '{}' }, NO);
  await linkFolder(join(folder, '.vscode'), join(folder, 'settings'));

  expect(await tools.run({ tool: 'edit_file', args: { path: 'settings/settings.json', old_text: '{}', new_text: '{ }' } })).toMatchObject({ outcome: 'declined' });
});

test('with the setting on, every change asks, and the question says what would change', async () => {
  const { tools, approve, folder } = await openWithUser({ 'a.txt': 'one\r\ntwo\r\n' }, YES, { askBeforeEveryChange: () => true });

  expect(await tools.run({ tool: 'edit_file', args: { path: 'a.txt', old_text: 'one', new_text: 'three\nfour' } })).toMatchObject({ outcome: 'changed' });

  expect(approve.mock.calls[0]?.[0]).toMatchObject({
    path: 'a.txt', kind: 'change', why: 'setting', lines: { added: 2, removed: 1 },
    before: Buffer.from('one\r\ntwo\r\n'), after: Buffer.from('three\r\nfour\r\ntwo\r\n'),
  });
  expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('three\r\nfour\r\ntwo\r\n');
});

test('what would be refused anyway is refused without a question', async () => {
  const { tools, approve } = await openWithUser({ '.vscode/settings.json': '{}', 'src/a.txt': '' }, YES);

  expect(await tools.run(write('.vscode/settings.json'))).toMatchObject({ isError: true, text: expect.stringMatching(/haven't read it/) as string });
  expect(await tools.run(remove('b.txt'))).toMatchObject({ isError: true, text: expect.stringMatching(/doesn't exist/) as string });
  expect(await tools.run(remove('src'))).toMatchObject({ isError: true, text: expect.stringMatching(/is a folder/) as string });
  expect(await tools.run(remove('.env'))).toMatchObject({ isError: true, text: expect.stringMatching(/passwords or keys/) as string });
  expect(approve).not.toHaveBeenCalled();
});

test('a file larger than 50 MB is not deleted, and one just as large is', async () => {
  const limit = 50 * 1024 * 1024;
  const { tools, folder } = await openWithUser({ 'large.bin': Buffer.alloc(limit), 'larger.bin': Buffer.alloc(limit + 1) }, YES);

  expect(await tools.run(remove('larger.bin'))).toMatchObject({ isError: true, text: expect.stringMatching(/50 MB.*ask the user to delete it/is) as string });
  expect(await tools.run(remove('large.bin'))).toMatchObject({ outcome: 'deleted' });
  expect(await readdir(folder)).toEqual(['larger.bin']);
}, 20_000);

/** What can happen to the project while the user decides about "src/a.txt". */
const MEANWHILE: Record<string, (at: { folder: string; around: string; unsaved: string[]; refuse: (why: string) => void }) => Promise<void>> = {
  'the folder is swapped for a link that leads out of the project': async ({ folder, around }) => {
    await mkdir(join(around, 'outside'));
    await writeFile(join(around, 'outside', 'a.txt'), 'one');
    await rename(join(folder, 'src'), join(folder, 'old'));
    await linkFolder(join(around, 'outside'), join(folder, 'src'));
  },
  'the folder is swapped for a link to another one in the project': async ({ folder }) => {
    await mkdir(join(folder, 'other'));
    await writeFile(join(folder, 'other', 'a.txt'), 'one');
    await rename(join(folder, 'src'), join(folder, 'old'));
    await linkFolder(join(folder, 'other'), join(folder, 'src'));
  },
  'the user types in the file': ({ folder, unsaved }) => {
    unsaved.push(join(folder, 'src', 'a.txt'));
    return Promise.resolve();
  },
  'the file is saved with something else in it': ({ folder }) => writeFile(join(folder, 'src', 'a.txt'), 'two'),
  'the file is deleted': ({ folder }) => rm(join(folder, 'src', 'a.txt')),
  'the folder is closed or no longer trusted': ({ refuse }) => {
    refuse('The folder is closed, so nothing was changed.');
    return Promise.resolve();
  },
};

test.each(Object.keys(MEANWHILE).flatMap((what) => [['deleting', what], ['changing', what]] as const))('%s a file after a yes still changes nothing if meanwhile %s', async (how, what) => {
  const unsaved: string[] = [];
  let refusal: string | null = null;
  let afterwards = {};
  const project = await openWithUser(
    { 'src/a.txt': 'one' },
    async () => {
      await MEANWHILE[what]?.({ folder: project.folder, around: project.around, unsaved, refuse: (why) => (refusal = why) });
      afterwards = await contentsOf(project.around);
      return true;
    },
    { askBeforeEveryChange: () => true, hasUnsavedChanges: (file) => unsaved.includes(file), whyNot: () => refusal },
  );
  const { tools, around, changes, conversation } = project;

  const call = how === 'deleting' ? remove('src/a.txt') : { tool: 'edit_file', args: { path: 'src/a.txt', old_text: 'one', new_text: 'three' } };
  const { text, isError, outcome } = await tools.run(call);

  expect({ isError, outcome }, text).toEqual({ isError: true, outcome: undefined });
  expect(await contentsOf(around)).toEqual(afterwards);
  expect(changes.list(conversation)).toEqual([]);
});

test('a new file is not created over one that appeared while the user decided', async () => {
  const project = await openWithUser({}, async () => {
    await writeFile(join(project.folder, 'conftest.py'), 'by the user');
    return true;
  });

  expect(await project.tools.run(write('conftest.py'))).toMatchObject({ isError: true });
  expect(await readFile(join(project.folder, 'conftest.py'), 'utf8')).toBe('by the user');
});

test('a withdrawn question changes nothing, even if the user clicks Allow at that moment', async () => {
  const stop = new AbortController();
  const { tools, folder, before } = await openWithUser({ 'a.txt': 'one' }, () => {
    stop.abort();
    return Promise.resolve(true);
  });

  expect(await tools.run(remove('a.txt'), stop.signal)).toEqual({ text: expect.stringMatching(/stopped/) as string, isError: true });

  expect(await contentsOf(folder)).toEqual(before);
});

test('nothing is changed if the user no longer waits for it when it is about to be written', async () => {
  const { tools, folder, before } = await openWithUser({ 'a.txt': 'one' }, YES, { whyNot: () => 'The user stopped waiting, so nothing was changed.' });

  expect(await tools.run({ tool: 'edit_file', args: { path: 'a.txt', old_text: 'one', new_text: 'two' } })).toEqual({ text: NOTHING_DONE, isError: true });
  expect(await contentsOf(folder)).toEqual(before);
});

test('what the user saves while a change is being prepared is not written over', async () => {
  // Asked after the file has been read, and before anything is written.
  const { tools, folder } = await openWithUser({ 'a.txt': 'one' }, YES, {
    whyNot: () => {
      writeFileSync(join(folder, 'a.txt'), 'one, by the user');
      return null;
    },
  });

  for (const call of [{ tool: 'edit_file', args: { path: 'a.txt', old_text: 'one', new_text: 'two' } }, remove('a.txt')]) {
    await writeFile(join(folder, 'a.txt'), 'one');
    expect(await tools.run(call)).toEqual({ text: NOTHING_DONE, isError: true });
    expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('one, by the user');
  }
  expect(await readdir(folder)).toEqual(['a.txt']);
});

test('nothing is changed if the user stops Claude while a change is being prepared', async () => {
  const stop = new AbortController();
  const { tools, folder, before } = await openWithUser({ 'a.txt': 'one' }, YES, {
    whyNot: () => {
      stop.abort();
      return null;
    },
  });

  expect(await tools.run({ tool: 'edit_file', args: { path: 'a.txt', old_text: 'one', new_text: 'two' } }, stop.signal)).toMatchObject({ isError: true });
  expect(await contentsOf(folder)).toEqual(before);
});

test('other files can be read and changed while the user decides about one', async () => {
  let decide: (isAllowed: boolean) => void = () => undefined;
  const { tools, folder } = await openWithUser({ 'a.txt': 'one', 'b.txt': 'one' }, () => new Promise((resolve) => (decide = resolve)));

  const deleting = tools.run(remove('a.txt'));
  expect(await tools.run({ tool: 'edit_file', args: { path: 'b.txt', old_text: 'one', new_text: 'two' } })).toMatchObject({ outcome: 'changed' });
  decide(true);

  expect(await deleting).toMatchObject({ outcome: 'deleted' });
  expect(await readdir(folder)).toEqual(['b.txt']);
});
