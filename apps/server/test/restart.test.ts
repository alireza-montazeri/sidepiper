import { expect, test } from 'vitest';
import { captureOutput } from './support/captureOutput';
import { startChat, type Chat } from './support/startChat';

const CODE = { mode: 'code', env: { system: 'linux' } };
const RESTARTED = { kind: 'error', text: 'The server restarted. Send your message again.', actor: 'user', cause: 'restarted' };

const RESTARTS: [string, (chat: Chat) => Promise<Chat>][] = [
  ['stopped properly', (chat) => chat.restart()],
  ['after a crash', (chat) => chat.restartAfterCrash()],
];

test.each(RESTARTS)('a step that runs when the server is %s ends as interrupted, the history says so, and the next message is answered', async (_how, restart) => {
  const chat = await startChat({ reply: [{ call: { tool: 'run_command', args: { command: 'npm test' } } }, { write: 'Never written.' }] });
  const id = await chat.client.start(CODE);
  await chat.client.say(id, 'Run the tests');
  await chat.client.calls(1);
  captureOutput();

  const { client, imitate } = await restart(chat);
  await imitate({ reply: [{ write: 'Done.' }] });

  expect(client.unansweredCallIds).toEqual([]);
  const { session, history } = await client.load(id);
  expect(session).toMatchObject({ status: 'idle', lastRequest: 'failed' });
  expect(history).toEqual([
    { kind: 'user', text: 'Run the tests' },
    { kind: 'step', tool: 'run_command', target: 'npm test', status: 'stopped', interrupted: true },
    RESTARTED,
  ]);
  await client.say(id, 'What happened?');
  await client.ended(id);
  expect((await client.load(id)).history.at(-1)).toEqual({ kind: 'assistant', text: 'Done.' });
});

const CUT_OFF = "tool: [Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check whether it took effect before relying on it or running it again.]";

test.each(RESTARTS)('after the server is %s during a call, the next message reaches Claude with that call cut off, once only', async (_how, restart) => {
  const chat = await startChat({ reply: [{ write: "I'll run them." }, { call: { tool: 'run_command', args: { command: 'npm test' } } }, { write: 'Never written.' }] });
  const id = await chat.client.start(CODE);
  await chat.client.say(id, 'Run the tests');
  await chat.client.calls(1);
  captureOutput();

  const { client, claude, imitate } = await restart(chat);
  await imitate({ reply: [{ write: 'Done.' }] });
  await client.say(id, 'What happened?');
  await client.ended(id);
  await client.say(id, 'Thanks');
  await client.ended(id, 2);

  const [first, second] = (await claude.asked()).slice(-2);
  expect(first?.known).toEqual([
    'user: \nRun the tests',
    "assistant: I'll run them.",
    'call: run_command {"command":"npm test"}',
    CUT_OFF,
    'assistant: No response requested.',
    'user: \nWhat happened?',
  ]);
  expect(second?.known.slice(6), 'told nothing more').toEqual(['assistant: Done.', 'user: \nThanks']);
});
