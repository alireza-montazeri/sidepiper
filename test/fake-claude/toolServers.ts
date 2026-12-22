import { readFileSync } from 'node:fs';

/** What one tool call gave back. */
export interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
}

/**
 * The tool server refused a message. Claude Code's tool client puts what the server answered into the error that Claude
 * gets, as the MCP SDK it is built on does. Not seen with the real Claude Code: assumed from that SDK.
 */
export class RefusedMessage extends Error {}

/** A tool server that Claude connected to, and the tools it got from it. */
export interface ToolServer {
  readonly name: string;
  /** As Claude reports them: "mcp__<server>__<tool>". */
  readonly tools: readonly string[];
  /** Those that say they only read, by the names their server gives them. */
  readonly onlyReads: ReadonlySet<string>;
  /** Ends early with an error if `signal` is aborted. Its request number is given to `onSent` once the call is on its way. */
  call(tool: string, args: object, signal: AbortSignal, onSent: (requestId: number) => void): Promise<ToolResult>;
  /** Tells the server that Claude no longer waits for this call, as Claude Code does when the user stops a reply. */
  cancel(requestId: number): Promise<void>;
}

/** What Claude Code reads from "--mcp-config". Only the parts the fake uses. */
interface Config {
  readonly mcpServers?: Readonly<Record<string, { readonly type?: string; readonly url?: string; readonly headers?: Record<string, string> }>>;
}

/**
 * Connects to every tool server in the file the way Claude Code 2.1.351 does over HTTP. Like the real one, it skips a
 * server called "workspace", which Claude Code reserves, and one it can't reach, without a word: Claude then simply
 * has fewer tools.
 */
export async function connectToolServers(configFile: string | undefined): Promise<ToolServer[]> {
  if (configFile === undefined) return [];
  const config = JSON.parse(readFileSync(configFile, 'utf8')) as Config;
  const servers = await Promise.all(
    Object.entries(config.mcpServers ?? {}).map(async ([name, entry]) => {
      if (name === 'workspace' || entry.type !== 'http' || entry.url === undefined) return null;
      try {
        return await connect(name, entry.url, entry.headers ?? {});
      } catch {
        return null;
      }
    }),
  );
  return servers.filter((server) => server !== null);
}

async function connect(name: string, url: string, headers: Record<string, string>): Promise<ToolServer> {
  let nextId = 0;
  const send = async (message: object, signal?: AbortSignal): Promise<unknown> => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      ...(signal && { signal }),
    });
    if (!response.ok) throw new RefusedMessage(`Error POSTing to endpoint (HTTP ${String(response.status)}): ${await response.text()}`);
    return response.status === 202 ? null : await response.json();
  };
  await send({ id: nextId++, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.351' } } });
  await send({ method: 'notifications/initialized' });
  const listed = (await send({ id: nextId++, method: 'tools/list' })) as {
    result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
  };
  return {
    name,
    tools: listed.result.tools.map((tool) => `mcp__${name}__${tool.name}`),
    onlyReads: new Set(listed.result.tools.filter(({ annotations }) => annotations?.readOnlyHint === true).map((tool) => tool.name)),
    async call(tool, args, signal, onSent) {
      const id = nextId++;
      const answer = send({ id, method: 'tools/call', params: { name: tool, arguments: args } }, signal);
      onSent(id);
      const { result, error } = (await answer) as { result?: { content: { text: string }[]; isError?: boolean }; error?: { message: string } };
      if (result === undefined) return { text: `MCP error: ${error?.message ?? 'no answer'}`, isError: true };
      return { text: result.content.map((part) => part.text).join(''), isError: result.isError === true };
    },
    async cancel(requestId) {
      await send({ method: 'notifications/cancelled', params: { requestId, reason: 'The user stopped the reply.' } });
    },
  };
}
