import { MAX_FILE_BYTES } from '@sidepiper/protocol';
import { readdir } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { openServerAndFolder } from './support/window';

test('text of letters that take several bytes gets advice with the real limit, also when it is too much for one call to the server', async () => {
  // Fewer characters than a file may have, but more bytes: two each, so the call still reaches the extension.
  const twoBytes = 'é'.repeat(MAX_FILE_BYTES / 2 + 1);
  // Three bytes each, so the call is larger than the server takes from Claude.
  const threeBytes = '€'.repeat(MAX_FILE_BYTES);
  const place = await openServerAndFolder(
    {
      reply: [
        { call: { tool: 'write_file', args: { path: 'a.txt', content: twoBytes } } },
        { call: { tool: 'write_file', args: { path: 'b.txt', content: threeBytes } } },
        { write: 'Done.' },
      ],
    },
    {},
  );
  const window = await place.openWindow();
  const id = await window.start();
  await window.say(id, 'Write them');
  await place.chat.client.ended(id);

  const received = (await place.chat.claude.received()).map(({ isError, text }) => ({ isError, text }));
  expect(received).toEqual([
    { isError: true, text: 'a.txt would be larger than 5 MB, which is the most SidePiper writes, so nothing was changed. Make it smaller, or spread it over several files.' },
    { isError: true, text: expect.stringMatching(/at most 5 MB, counted in bytes as UTF-8.*Nothing was changed\. Make it smaller, or spread it over several files\./s) as string },
  ]);
  expect(await readdir(place.folder)).toEqual([]);
}, 60_000);
