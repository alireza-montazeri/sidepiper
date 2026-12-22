import { expect, test } from 'vitest';
import { settle, until } from '../../../../test/support/clock';
import { requestTo } from '../../../../test/support/relay';
import { never } from '../../../server/test/support/toolServer';
import { MARK, nodeRuns, PROGRAMS, stillRunning, timesRun, untilStarted } from './support/programs';
import { openServerAndFolder } from './support/window';

const RESTARTED = { kind: 'error', text: 'The server restarted. Send your message again.', actor: 'user', cause: 'restarted' };

test.each(['restart', 'restartAfterCrash'] as const)('after a %s of the server while a question waits, the question is gone, and a late yes changes nothing', async (how) => {
  const command = nodeRuns('mark.cjs');
  const place = await openServerAndFolder({ reply: [{ call: { tool: 'run_command', args: { command } } }, { write: 'Never written.' }] }, { 'mark.cjs': MARK });
  const window = await place.openWindow();
  const id = await window.start();
  await window.say(id, 'Run it');
  await until(() => window.control.approvals.of(id) !== null);
  const question = window.control.approvals.of(id) ?? never();

  await place.restartServer(how);
  await until(() => window.control.approvals.of(id) === null);
  window.control.approvals.answer(question.id, true);
  await settle();

  expect(await timesRun(place.folder)).toBe(0);
  expect((await place.chat.client.load(id)).history).toEqual([
    { kind: 'user', text: 'Run it' },
    { kind: 'step', tool: 'run_command', target: command, status: 'stopped', interrupted: true },
    RESTARTED,
  ]);
}, 20_000);

test('a restart of the server while a command runs ends the command, with everything it started', async () => {
  const command = nodeRuns('chain.cjs');
  const place = await openServerAndFolder({ reply: [{ call: { tool: 'run_command', args: { command } } }, { write: 'Never written.' }] }, PROGRAMS);
  const window = await place.openWindow();
  const id = await window.start();
  await window.say(id, 'Run it');
  await window.answer(id, true);
  const started = await untilStarted(place.folder, 3);

  await place.restartServer('restart');

  await until(async () => (await stillRunning(started)).length === 0);
}, 20_000);

test('a result whose sending fails while the events keep coming is sent again after a short wait, and counts once', async () => {
  const place = await openServerAndFolder({ reply: [{ call: { tool: 'read_file', args: { path: 'notes.txt' } } }, { write: 'Done.' }] }, { 'notes.txt': 'albatross' });
  const window = await place.openWindow();
  const id = await window.start();
  const lost = place.relay.lose(requestTo('POST', '/v1/tool-results'), 'there');
  await window.say(id, 'Read it');
  await lost;

  await place.chat.client.ended(id);

  expect((await place.chat.claude.received()).map(({ text }) => text)).toEqual(['1\talbatross']);
}, 20_000);
