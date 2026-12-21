import { readFile } from 'node:fs/promises';
import type { FakeClaude } from '../../../../test/fake-claude/createFakeClaude';
import { send } from './send';
import type { TestServer } from './testServer';

/** Where the latest start of Claude for this conversation reaches its tools, and with which token, from the file it was given. */
export async function toolAccessOf(claude: FakeClaude, sessionId: string): Promise<{ path: string; token: string }> {
  const config = JSON.parse(await readFile(await toolFileOf(claude, sessionId), 'utf8')) as {
    mcpServers: Record<string, { url: string; headers: { Authorization: string } }>;
  };
  const entry = config.mcpServers.sidepiper ?? never();
  return { path: new URL(entry.url).pathname, token: entry.headers.Authorization.replace('Bearer ', '') };
}

/** The file that the latest Claude of this conversation got its token from. */
export async function toolFileOf(claude: FakeClaude, sessionId: string): Promise<string> {
  const starts = (await claude.calls()).filter(({ args }) => args.includes(sessionId) && args.includes('--mcp-config'));
  const args = starts.at(-1)?.args ?? never();
  return args[args.indexOf('--mcp-config') + 1] ?? never();
}

/** As Claude Code sends a message to its tool server. The connection is dropped if `signal` is aborted. */
export async function callDirectly(
  server: TestServer,
  path: string,
  token: string | null,
  message: object,
  signal?: AbortSignal,
): Promise<{ status: number | undefined; answer: unknown }> {
  const headers = { 'Content-Type': 'application/json', ...(token !== null && { Authorization: `Bearer ${token}` }) };
  const { status, body } = await send(server.url, path, { method: 'POST', headers, body: Buffer.from(JSON.stringify(message)), ...(signal && { signal }) });
  return { status, answer: body === '' ? undefined : (JSON.parse(body) as unknown) };
}

export function never(): never {
  throw new Error('Expected a value.');
}
