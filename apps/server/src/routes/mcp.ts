import type { ServerResponse } from 'node:http';
import { isToolName, MAX_CLAUDE_MESSAGE_BYTES, MAX_FILE_BYTES, TOOL_NAMES, TOOL_SERVER, TOOLS } from '@sidepiper/protocol';
import * as z from 'zod';
import { READ_SKILL_FILE } from '../claude/skillFiles';
import { waitWithoutLimit } from '../http/connections';
import { HttpError } from '../http/httpError';
import { SMALL_BODY_BYTES, type Exchange, type Guard, type Route } from '../http/route';
import { PRIVATE_ANSWER, sendJson } from '../http/sendJson';
import { parseJson } from '../parseJson';
import type { Session } from '../sessions/session';
import type { Sessions } from '../sessions/sessions';
import type { ToolOutcome } from '../tools/toolCalls';

/**
 * Versions of the tool protocol (MCP) that this server can speak. They differ in nothing it uses, so it agrees to the one
 * Claude asks for, or offers the newest.
 */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const IdSchema = z.union([z.string().max(200), z.int()]);

const MessageSchema = z.object({ jsonrpc: z.literal('2.0'), id: IdSchema.optional(), method: z.string().max(200), params: z.unknown().optional() });

const InitializeSchema = z.object({ protocolVersion: z.string().max(200) });

const CallSchema = z.object({ name: z.string().max(200), arguments: z.unknown().optional() });

const CancelledSchema = z.object({ requestId: IdSchema });

/**
 * Only a call with a whole file, or two long texts, comes near the limit. Claude counts characters, and its limit for a
 * text is in characters, so it is told the limit that it went past: the file's bytes.
 */
const TOO_LARGE_FOR_CLAUDE = `That is too much text for one tool call. A file you write or change can be at most ${MAX_FILE_BYTES / 1024 / 1024} MB, counted in bytes as UTF-8, where most letters outside English take two or three bytes. Nothing was changed. Make it smaller, or spread it over several files.`;

/** How each tool is described to Claude. Claude Code calls several at once only of those that say they only read. */
const TOOL_LIST = TOOL_NAMES.map((name) => {
  // Without "$schema", which only names the version of JSON Schema, and which tool descriptions don't need.
  const inputSchema: Record<string, unknown> = { ...z.toJSONSchema(TOOLS[name].args) };
  delete inputSchema.$schema;
  return {
    name,
    description: TOOLS[name].description,
    inputSchema,
    annotations: { readOnlyHint: TOOLS[name].onlyReads, destructiveHint: !TOOLS[name].onlyReads, idempotentHint: TOOLS[name].onlyReads, openWorldHint: false },
  };
});

const SkillFileSchema = z.strictObject({ path: z.string().max(4_000) });

/** Only where Claude has skills. The server answers it, so the user's computer doesn't know it. */
const SKILL_FILE_TOOL = {
  name: READ_SKILL_FILE,
  description: 'Reads a text file that belongs to a skill, by its full path in the folder that the skill names as its own. Not for files of the project.',
  inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'The full path of the file on the server' } }, required: ['path'], additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/**
 * Where Claude Code reaches SidePiper's tools: "/mcp/<conversation>", with the token of the Claude that runs for that
 * conversation now. The access key doesn't open it, and its token opens nothing else.
 */
export function mcpRoutes(sessions: Sessions, version: string): Route[] {
  /** An unknown conversation gets the same answer as a wrong token, so that nobody can learn which ones exist. */
  const requireSession = ({ id, request }: Pick<Exchange, 'id' | 'request'>): Session => {
    const [, token = ''] = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '') ?? [];
    const session = sessions.findAnywhere(id);
    if (!session?.acceptsToken(token)) {
      throw new HttpError(401, 'This address is only for the Claude that SidePiper started for one conversation.');
    }
    return session;
  };
  // Each route asks for the session once more as it answers, because Claude may have ended while its message arrived.
  const guard: Guard = { admit: requireSession, tooLarge: TOO_LARGE_FOR_CLAUDE };
  return [
    {
      method: 'POST',
      path: '/mcp/:id',
      guard,
      maxBytes: MAX_CLAUDE_MESSAGE_BYTES,
      handle(exchange) {
        answerMessage(requireSession(exchange), exchange, version);
      },
    },
    {
      // Claude Code asks for a stream of messages from the server. There are none, and this is how to say so.
      method: 'GET',
      path: '/mcp/:id',
      guard,
      maxBytes: SMALL_BODY_BYTES,
      handle(exchange) {
        requireSession(exchange);
        sendJson(exchange.response, 405, { error: 'This tool server sends nothing by itself.' });
      },
    },
    {
      method: 'DELETE',
      path: '/mcp/:id',
      guard,
      maxBytes: SMALL_BODY_BYTES,
      handle(exchange) {
        requireSession(exchange);
        sendJson(exchange.response, 200, {});
      },
    },
  ];
}

function answerMessage(session: Session, { body, response }: Exchange, version: string): void {
  const message = MessageSchema.safeParse(parseJson(body.toString('utf8')));
  if (!message.success) {
    sendJson(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'This is not a JSON-RPC message that this server takes.' } });
    return;
  }
  const { id, method, params } = message.data;
  if (id === undefined) {
    // A notification. None needs an answer.
    const cancelled = method === 'notifications/cancelled' ? CancelledSchema.safeParse(params).data : undefined;
    if (cancelled) session.cancelCall(cancelled.requestId);
    response.writeHead(202, PRIVATE_ANSWER).end();
    return;
  }
  const reply = (result: object) => {
    sendJson(response, 200, { jsonrpc: '2.0', id, result });
  };
  switch (method) {
    case 'initialize': {
      const asked = InitializeSchema.safeParse(params).data?.protocolVersion ?? '';
      reply({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: TOOL_SERVER, version },
      });
      return;
    }
    case 'ping':
      reply({});
      return;
    case 'tools/list':
      reply({ tools: session.hasSkills ? [...TOOL_LIST, SKILL_FILE_TOOL] : TOOL_LIST });
      return;
    case 'tools/call':
      callTool(session, id, params, response);
      return;
    default:
      sendJson(response, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `This tool server doesn't know "${method}".` } });
  }
}

/** A call that the server can judge by itself is answered at once. Any other waits, however long, for the user's computer. */
function callTool(session: Session, requestId: string | number, params: unknown, response: ServerResponse): void {
  const answer = ({ text, isError }: ToolOutcome) => {
    if (response.destroyed) return;
    sendJson(response, 200, { jsonrpc: '2.0', id: requestId, result: { content: [{ type: 'text', text }], isError } });
  };
  const call = CallSchema.safeParse(params);
  if (session.hasSkills && call.data?.name === READ_SKILL_FILE) {
    const args = SkillFileSchema.safeParse(call.data.arguments);
    if (args.success) void session.readSkillFile(args.data.path, answer);
    else answer({ text: `The arguments for ${READ_SKILL_FILE} aren't right:\n${z.prettifyError(args.error)}`, isError: true });
    return;
  }
  if (!call.success || !isToolName(call.data.name)) {
    answer({ text: `There is no tool called "${call.data?.name ?? ''}". Use one of these: ${TOOL_NAMES.join(', ')}.`, isError: true });
    return;
  }
  const { name } = call.data;
  const args = TOOLS[name].args.safeParse(call.data.arguments ?? {});
  if (!args.success) {
    answer({ text: `The arguments for ${name} aren't right:\n${z.prettifyError(args.error)}`, isError: true });
    return;
  }
  session.callTool({ requestId, tool: name, args: args.data }, answer);
  // Claude waits for the user's computer, up to a day.
  if (!response.writableEnded) waitWithoutLimit(response.req);
  // Claude Code doesn't try a dropped call again, so nobody would ever read the result.
  response.once('close', () => {
    if (!response.writableEnded) session.cancelCall(requestId);
  });
}
