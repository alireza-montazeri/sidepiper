import type { ServerResponse } from 'node:http';

/**
 * On every answer. Answers hold conversations and the user's work, so no proxy or browser may keep them, and a browser
 * that is led to one must not take it for a page or a script.
 */
export const PRIVATE_ANSWER = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } as const;

export function sendJson(response: ServerResponse, status: number, body: object): void {
  const data = Buffer.from(JSON.stringify(body));
  response.writeHead(status, { ...PRIVATE_ANSWER, 'Content-Type': 'application/json', 'Content-Length': data.length });
  response.end(data);
}
