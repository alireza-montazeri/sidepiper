import { expect, test } from 'vitest';
import { captureOutput } from './support/captureOutput';
import { startChat, type Chat } from './support/startChat';

const CODE = { mode: 'code', env: { system: 'linux' } };
const RESTARTED = { kind: 'error', text: 'The server restarted. Send your message again.' };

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
