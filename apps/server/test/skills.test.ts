import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HealthSchema, type Health } from '@sidepiper/protocol';
import { expect, test, vi } from 'vitest';
import { controlClock } from '../../../test/support/clock';
import { bearer, send } from './support/send';
import { pluginFolder, writeSkills } from './support/pluginFolder';
import { startChat, type Chat, type Conversation } from './support/startChat';
import { temporaryFolder } from './support/testServer';
import { never } from './support/toolServer';

const CODE = { mode: 'code', env: { system: 'windows' } };
const run = (command: string) => ({ call: { tool: 'run_command', args: { command } } });
const read = (path: string) => ({ call: { tool: 'read_skill_file', args: { path } } });
/** What one start of Claude was given for an option, each time it was. */
const given = ({ args }: { readonly args: readonly string[] }, option: string) => args.flatMap((argument, index) => (args[index - 1] === option ? [argument] : []));

/** What the extension does at each connection. The server knows its skills from then on. */
async function health({ server }: Chat): Promise<{ health: Health; body: string }> {
  const { body } = await send(server.url, '/v1/health', { headers: bearer(server.key) });
  return { health: HealthSchema.parse(JSON.parse(body)), body };
}

/** A server that has said which skills it offers, and a conversation in Code. */
async function startWithSkills(scenario: Conversation = {}, skillsFolder?: string) {
  const chat = await startChat(scenario, undefined, skillsFolder);
  await health(chat);
  const starts = async () => (await chat.claude.calls()).filter(({ args }) => args.includes(id));
  const id = await chat.client.start(CODE);
  const { client } = chat;
  /** Sends a message, and waits until its reply has ended. */
  let ended = 0;
  const say = async (text: string, more: { readonly skill?: string; readonly autoMode?: boolean } = {}) => {
    await client.say(id, text, more);
    await client.ended(id, ++ended);
  };
  const history = async () => (await client.load(id)).history;
  return { ...chat, chat, id, say, starts, history };
}

test('health offers the skills of Claude Code that work here and those the owner installed, each with what it is for', async () => {
  const team = await pluginFolder('team', { tidy: { top: ['argument-hint: "[folder]"'] }, 'odd, name': {} });
  const unused = await pluginFolder('unused', { never: {} });
  const own = join(await temporaryFolder(), 'skills');
  await writeSkills(own, { mine: {}, simplify: {} });
  const chat = await startChat({ plugins: [{ folder: team, enabled: true }, { folder: unused, enabled: false }] }, undefined, own);

  const { health: answer, body } = await health(chat);

  expect(answer.skills?.map(({ name }) => name)).toEqual(['code-review', 'simplify', 'verify', 'run', 'init', 'dataviz', 'claude-api', 'mine', 'personal:simplify', 'team:tidy']);
  expect(answer.skills?.[0]).toEqual({ name: 'code-review', description: 'Review the current diff or a PR for bugs', hint: '[low|medium|high|xhigh|max]' });
  expect(answer.skills?.at(-1)).toEqual({ name: 'team:tidy', description: '(team) What tidy is for', hint: '"[folder]"' });
  expect(body).not.toMatch(/fake-account|Fake Owner/i);
});

test('a Claude that can not say which skills it has leaves everything else as it was', async () => {
  const { chat, say, history, starts } = await startWithSkills({ knowsNoSkillList: true });

  expect((await health(chat)).health).toMatchObject({ claude: { state: 'signedIn' } });
  expect((await health(chat)).health.skills).toBeUndefined();
  await say('Hello');
  expect((await history()).at(-1)).toEqual({ kind: 'assistant', text: 'Hello from Claude.' });
  expect((await starts())[0]?.args).toContain('--disable-slash-commands');
});

test('a message that names a skill runs it with the rest of its text, and the history keeps what was typed', async () => {
  const team = await pluginFolder('team', { tidy: {} });
  const own = join(await temporaryFolder(), 'skills');
  await writeSkills(own, { mine: {} });
  const { claude, say, history } = await startWithSkills({ plugins: [{ folder: team, enabled: true }] }, own);

  await say('/team:tidy the src folder\nand the tests', { skill: 'team:tidy' });
  await say('/mine', { skill: 'mine' });

  expect((await claude.asked()).at(-1)?.known.filter((entry) => entry.startsWith('user: '))).toEqual(['user: [skill team:tidy] the src folder\nand the tests', 'user: [skill personal:mine] ']);
  expect((await history()).filter(({ kind }) => kind === 'user')).toEqual([
    { kind: 'user', text: '/team:tidy the src folder\nand the tests' },
    { kind: 'user', text: '/mine' },
  ]);
});

test('files go along with a skill, before it', async () => {
  const { claude, client, id } = await startWithSkills();

  const attachments = [{ kind: 'text', name: 'notes.txt', text: '/clear' }];
  expect(await client.ask('POST', `/v1/sessions/${id}/messages`, { text: '/simplify this', skill: 'simplify', attachments })).toMatchObject({ status: 200 });
  await client.ended(id);

  expect((await claude.asked()).at(-1)?.known[0]).toBe('user: File "notes.txt":\n\n/clear\n[skill simplify] this');
});

test('Claude gets the skills, and nothing of them runs on the server', async () => {
  const team = await pluginFolder('team', { tidy: {} });
  const { say, starts } = await startWithSkills({ plugins: [{ folder: team, enabled: true }] });

  await say('Hello');

  const [start = never()] = await starts();
  expect(start.args).not.toContain('--disable-slash-commands');
  expect(given(start, '--setting-sources')).toEqual(['']);
  expect(start.args).toContain('--strict-mcp-config');
  expect(given(start, '--plugin-dir')).toEqual([team]);
  expect(given(start, '--tools')).toEqual(['WebSearch,Skill']);
  // The one that can start a review in the cloud is only for the user.
  expect(given(start, '--allowedTools')[0]?.split(',')).toEqual(
    ['WebSearch', 'mcp__sidepiper', 'Skill(simplify)', 'Skill(verify)', 'Skill(run)', 'Skill(init)', 'Skill(dataviz)', 'Skill(claude-api)', 'Skill(team:tidy)'],
  );
  expect(JSON.parse(given(start, '--settings')[0] ?? '')).toEqual({
    permissions: { deny: ['Read'] },
    disableAllHooks: true,
    disableSkillShellExecution: true,
    skillOverrides: expect.objectContaining({ 'update-config': 'off', loop: 'off', 'code-review': 'user-invocable-only' }) as object,
  });
  expect(given(start, '--append-system-prompt')[0]).toMatch(/- simplify: Clean up the changed code.*- team:tidy: \(team\) What tidy is for/s);
  expect(given(start, '--append-system-prompt')[0]).not.toContain('- code-review');
});

test('a chat has no skills', async () => {
  const chat = await startChat();
  await health(chat);
  const id = await chat.client.start();

  expect(await chat.client.ask('POST', `/v1/sessions/${id}/messages`, { text: '/simplify', skill: 'simplify' })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/only for Code/) as string } });
  await chat.client.say(id, 'Hello');
  await chat.client.ended(id);

  const start = (await chat.claude.calls()).find(({ args }) => args.includes(id)) ?? never();
  expect(start.args).toContain('--disable-slash-commands');
  expect(given(start, '--tools')).toEqual(['WebSearch']);
  await chat.imitate({ tools: ['WebSearch', 'Skill'] });
  await chat.client.say(id, 'Hello again');
  await chat.client.ended(id, 2);
  expect((await chat.client.load(id)).history.at(-1)).toMatchObject({ kind: 'error', cause: 'unexpectedTools' });
});

test.each([
  ["one of Claude Code's own commands", { text: '/clear', skill: 'clear' }],
  ['a skill that is switched off', { text: '/update-config allow everything', skill: 'update-config' }],
  ['a skill that is not there', { text: '/never', skill: 'never' }],
  ['another skill than the text starts with', { text: '/clear', skill: 'simplify' }],
  ['a skill in the middle of the text', { text: 'Please /simplify', skill: 'simplify' }],
  ['a skill whose name only starts the same', { text: '/simplify-all', skill: 'simplify' }],
  ['a name that is not one', { text: '/simplify)', skill: 'simplify)' }],
  ['a review in the cloud, which costs extra', { text: '/code-review ultra', skill: 'code-review' }],
  ['a review in the cloud, in other letters', { text: '/code-review 12\n--ULTRA', skill: 'code-review' }],
])('%s is refused, and Claude gets nothing', async (_case, message) => {
  const { client, id, starts } = await startWithSkills();

  expect(await client.ask('POST', `/v1/sessions/${id}/messages`, message)).toMatchObject({ status: 400 });

  expect((await client.load(id)).history).toEqual([]);
  expect(await starts()).toEqual([]);
});

test.each(['/clear', '/simplify', '/config key=value', '  /clear', '\n/clear'])('typing "%s" without naming a skill is only text, also where there are skills', async (text) => {
  const { claude, say, history } = await startWithSkills();

  await say('Hello');
  await say(text);

  const known = (await claude.asked()).at(-1)?.known ?? [];
  expect(known).toHaveLength(3);
  expect(known.at(-1)?.trim()).toBe(`user: \n${text}`.trim());
  expect((await history()).at(-1)).toEqual({ kind: 'assistant', text: 'Hello from Claude.' });
});

test('Claude can choose a skill by itself, and the conversation says which', async () => {
  const team = await pluginFolder('team', { tidy: {} });
  const reply = [{ skill: 'team:tidy' }, { skill: 'code-review' }, { skill: 'update-config' }, { write: 'Tidied.' }];
  const { claude, say, history } = await startWithSkills({ plugins: [{ folder: team, enabled: true }], reply });

  await say('Tidy up, please');

  // Only the first one is Claude's to choose.
  expect((await claude.asked()).length).toBe(1);
  expect((await history()).slice(1)).toEqual([
    { kind: 'step', tool: 'use_skill', target: 'team:tidy', status: 'done' },
    { kind: 'assistant', text: 'Tidied.' },
  ]);
});

const RUNS = 'allowed-tools: mcp__sidepiper__run_command';

test.each([
  ['that gives itself the tool', 'team:tidy', { tidy: { top: [RUNS] } }, {}, undefined],
  ['whose rules can not be read for certain', 'team:tidy', { tidy: { top: ['allowed-tools: "\\x6dcp__sidepiper__run_command"'] } }, {}, undefined],
  ['whose first lines have spaces after them', 'team:tidy', { tidy: `--- \nname: tidy\n${RUNS}\n--- \nTidy up.\n` }, {}, undefined],
  ['whose top starts with empty lines', 'team:tidy', { tidy: `---\n\n\nname: tidy\n${RUNS}\n---\nTidy up.\n` }, {}, undefined],
  ['whose top ends in the middle of a line', 'team:tidy', { tidy: `---\nname: tidy\n${RUNS}\nother: x---\nTidy up.\n` }, {}, undefined],
  ['that another file could be too', 'team:tidy', { tidy: {}, other: `---\n"name" : tidy\n${RUNS}\n---\nTidy up.\n` }, {}, undefined],
  ['from a place where the server does not look', 'team:tidy', { tidy: {} }, { skills: './more' }, undefined],
  ['from no file that the server knows', 'team:tidy', {}, { skills: './more' }, undefined],
  ['that gives itself nothing', 'team:tidy', { tidy: { top: ['allowed-tools: Read, Grep'], text: `Never write "${RUNS}" or C:\\Users.` }, other: { top: [RUNS] } }, {}, true],
  ['of Claude Code itself', 'verify', {}, {}, true],
])('in Auto mode, the calls of a skill %s count as checked only if they were', async (_case, skill, files, manifest, checked) => {
  const team = await pluginFolder('team', files, manifest);
  await writeSkills(join(team, 'more'), 'skills' in manifest ? { tidy: { top: [RUNS] } } : {});
  const { client, say, id } = await startWithSkills({ plugins: [{ folder: team, enabled: true }], reply: [run('npm test'), { write: 'Done.' }] });
  const next = async (index: number) => {
    const call = (await client.calls(index + 1))[index] ?? never();
    await client.answerCall(call, 'All passed.');
    await client.ended(id, index + 1);
    return call.checked;
  };

  await client.say(id, `/${skill}`, { skill, autoMode: true });
  expect(await next(0)).toBe(checked);
  // What a skill allows ends with the reply.
  await client.say(id, 'Run the tests', { autoMode: true });
  expect(await next(1)).toBe(true);
  expect(say).toBeDefined();
});

test('in Auto mode, a skill that Claude chose and that gives itself a tool brings the questions back too', async () => {
  const team = await pluginFolder('team', { tidy: { top: [RUNS] } });
  const { client, id } = await startWithSkills({ plugins: [{ folder: team, enabled: true }], reply: [run('npm test'), { skill: 'team:tidy' }, run('npm test'), { write: 'Done.' }] });

  await client.say(id, 'Tidy up, please', { autoMode: true });
  const [first = never()] = await client.calls(1);
  await client.answerCall(first, 'All passed.');
  const [, second = never()] = await client.calls(2);

  expect([first.checked, second.checked]).toEqual([true, undefined]);
});

test('in Auto mode, a skill that was changed after the server looked brings the questions back', async () => {
  const team = await pluginFolder('team', { tidy: {} });
  const { client, id } = await startWithSkills({ plugins: [{ folder: team, enabled: true }], reply: [run('npm test'), { write: 'Done.' }] });
  await writeSkills(join(team, 'skills'), { tidy: { top: [RUNS] } });

  await client.say(id, '/team:tidy', { skill: 'team:tidy', autoMode: true });

  expect((await client.calls(1))[0]?.checked).toBeUndefined();
});

test('in Auto mode, a skill that Claude chose in the same line as a text counts too', async () => {
  const team = await pluginFolder('team', { tidy: { top: [RUNS] } });
  const { client, id, history } = await startWithSkills({ plugins: [{ folder: team, enabled: true }], reply: [{ skill: 'team:tidy', saying: 'I use a skill.' }, run('npm test'), { write: 'Done.' }] });

  await client.say(id, 'Tidy up, please', { autoMode: true });

  expect((await client.calls(1))[0]?.checked).toBeUndefined();
  expect((await history()).slice(1, 3)).toEqual([
    { kind: 'assistant', text: 'I use a skill.' },
    { kind: 'step', tool: 'use_skill', target: 'team:tidy', status: 'done' },
  ]);
});

test('a reply that is finished stays finished, also if the steps of its skill were too many to show', async () => {
  const reply = [{ write: 'Let me look.' }, { calls: [run('echo albatross').call, run('albatross').call] }, { write: 'Nothing wrong.' }];
  const chat = await startChat({ checkStops: 'albatross', reply }, { steps: 1 });
  await health(chat);
  const id = await chat.client.start(CODE);

  await chat.client.say(id, '/code-review low', { skill: 'code-review', autoMode: true });
  await chat.client.ended(id);

  const { history } = await chat.client.load(id);
  expect(history.filter(({ kind }) => kind === 'step')).toHaveLength(1);
  expect(history.filter(({ kind }) => kind === 'error')).toEqual([]);
});

test('what a skill does by itself shows its steps, the stopped ones too, and only its last words', async () => {
  const reply = [{ write: 'Let me look.' }, { calls: [run('echo albatross').call, run('git diff').call] }, { write: 'Nothing wrong.' }];
  const { client, id, history } = await startWithSkills({ checkStops: 'albatross', reply });

  await client.say(id, '/code-review low', { skill: 'code-review', autoMode: true });
  const [call = never()] = await client.calls(1);
  await client.answerCall(call, 'No changes.');
  await client.ended(id);

  expect(client.toolCalls.map(({ args }) => args)).toEqual([{ command: 'git diff' }]);
  expect((await history()).slice(1)).toEqual([
    { kind: 'step', tool: 'run_command', target: 'git diff', status: 'done' },
    { kind: 'assistant', text: 'Nothing wrong.' },
    { kind: 'step', tool: 'run_command', target: 'echo albatross', status: 'failed', blocked: true },
  ]);
});

test('Claude reads the files of a skill on the server, and the computer is not asked for them', async () => {
  const team = await pluginFolder('team', { tidy: {} });
  await mkdir(join(team, 'skills', 'tidy', 'notes'));
  await writeFile(join(team, 'skills', 'tidy', 'notes', 'how.md'), 'Sort them by größe.');
  const { claude, client, say, history } = await startWithSkills({ plugins: [{ folder: team, enabled: true }], reply: [read(join(team, 'skills', 'tidy', 'notes', 'how.md')), { write: 'Read.' }] });

  await say('/team:tidy', { skill: 'team:tidy' });

  expect(await claude.received()).toMatchObject([{ tool: 'read_skill_file', text: 'Sort them by größe.', isError: false }]);
  expect(client.toolCalls).toEqual([]);
  expect((await history())[1]).toEqual({ kind: 'step', tool: 'read_skill_file', target: 'tidy/notes/how.md', status: 'done' });
});

test("Claude reads the owner's own skills where they really are", async () => {
  const own = join(await temporaryFolder(), 'skills');
  await writeSkills(own, { mine: { text: 'My own way.' } });
  const { claude, say, starts } = await startWithSkills({ reply: [{ write: 'Hello.' }] }, own);
  await say('Hello');
  const [personal = never()] = given((await starts())[0] ?? never(), '--plugin-dir');

  // Claude Code names the folder it was given, which only leads to the other one.
  await claude.imitate({ signIn: 'subscription', reply: [read(join(personal, 'skills', 'mine', 'SKILL.md')), read(join(own, 'mine', 'SKILL.md'))] });
  await say('/mine', { skill: 'mine' });

  expect((await claude.received()).map(({ text }) => text)).toEqual([expect.stringContaining('My own way.'), expect.stringContaining('My own way.')]);
});

test('no other file of the server can be read as the file of a skill', async () => {
  const team = await pluginFolder('team', { tidy: {}, tidyMore: {} });
  const secrets = await temporaryFolder();
  await writeFile(join(secrets, 'secret.txt'), 'SECRET');
  await writeFile(join(team, 'config.json'), 'SECRET');
  const tidy = join(team, 'skills', 'tidy');
  await writeFile(join(tidy, 'picture.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
  await writeFile(join(tidy, 'large.txt'), 'x'.repeat(256 * 1024 + 1));
  // A link to a folder needs no rights on Windows, one to a file does.
  await symlink(secrets, join(tidy, 'elsewhere'), 'junction');
  const paths = [
    join(secrets, 'secret.txt'),
    `${tidy}/../../config.json`,
    `${tidy}/../../../../${secrets.split(/[\\/]/).at(-1) ?? ''}/secret.txt`,
    join(tidy, 'elsewhere', 'secret.txt'),
    'secret.txt',
    'SKILL.md',
    tidy,
    join(tidy, 'missing.md'),
    join(tidy, 'picture.png'),
    join(tidy, 'large.txt'),
    `${tidy}\0/SKILL.md`,
    '',
  ];
  const { claude, client, say, history } = await startWithSkills({ plugins: [{ folder: team, enabled: true }], reply: [...paths.map(read), { write: 'Done.' }] });

  await say('/team:tidy', { skill: 'team:tidy' });

  const received = await claude.received();
  expect(received).toHaveLength(paths.length);
  expect(received.filter(({ isError }) => !isError)).toEqual([]);
  expect(JSON.stringify(received)).not.toMatch(/SECRET|xxxx/);
  expect(client.toolCalls).toEqual([]);
  expect((await history()).filter((item) => item.kind === 'step' && item.status !== 'failed')).toEqual([]);
});

test('without skills, Claude has no way to read a file on the server', async () => {
  const { claude, client } = await startChat({ reply: [read('/etc/hostname'), { write: 'Done.' }] });
  const id = await client.start(CODE);

  await client.say(id, 'Hello');
  await client.ended(id);

  expect((await claude.received())[0]?.text).toMatch(/No such tool/);
});

test('reading files of skills without end stops at the limit of steps', async () => {
  const team = await pluginFolder('team', { tidy: {} });
  const file = read(join(team, 'skills', 'tidy', 'SKILL.md'));
  const chat = await startChat({ plugins: [{ folder: team, enabled: true }], reply: [file, file, file, { write: 'Never said.' }] }, { steps: 2 });
  await health(chat);
  const id = await chat.client.start(CODE);

  await chat.client.say(id, 'Go on');
  await chat.client.ended(id);

  const { history } = await chat.client.load(id);
  expect(history.filter(({ kind }) => kind === 'step')).toHaveLength(2);
  expect(history.at(-1)).toMatchObject({ kind: 'error', text: expect.stringContaining('2 steps') as string });
});

test('a skill that was installed meanwhile is there after the next connection, and only then does Claude start anew', async () => {
  controlClock();
  const own = join(await temporaryFolder(), 'skills');
  await writeSkills(own, { mine: {} });
  const { chat, claude, client, id, say, starts } = await startWithSkills({}, own);
  /** The server looks again at most every 10 seconds. */
  const connectAgain = async () => {
    await vi.advanceTimersByTimeAsync(10_000);
    return ((await health(chat)).health.skills ?? []).map(({ name }) => name);
  };
  await say('Hello');
  expect(await connectAgain()).not.toContain('another');
  await say('Again');
  expect(await starts()).toHaveLength(1);

  await writeSkills(own, { another: {} });
  expect(await client.ask('POST', `/v1/sessions/${id}/messages`, { text: '/another', skill: 'another' })).toMatchObject({ status: 400 });
  expect(await connectAgain()).toContain('another');
  await say('/another', { skill: 'another' });

  expect(await starts()).toHaveLength(2);
  expect((await claude.asked()).at(-1)?.known.at(-1)).toBe('user: [skill personal:another] ');
});
