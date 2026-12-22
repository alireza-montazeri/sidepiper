import { ClientRequest, STATUS_CODES } from 'node:http';
import type { Listening } from './listeningPorts';

/** What Claude gets of a page, as JavaScript counts characters. */
export const MAX_PAGE_TEXT = 20_000;

/** Never more is read, whatever the app sends. Enough for the text above in any encoding. */
const MAX_PAGE_BYTES = 4 * MAX_PAGE_TEXT;

/** A Location header is the app's text, and goes to Claude. */
const MAX_LOCATION = 2_000;

export interface Page {
  readonly status: number;
  readonly type: string;
  /** Where a redirect leads. Never followed. */
  readonly location: string | null;
  /** Null if it isn't text. */
  readonly text: string | null;
  readonly isCut: boolean;
}

/** The app didn't answer in time, or couldn't be reached. The message is for Claude. */
export class NoPage extends Error {}

export interface PageToLoad {
  /** Exactly where the app's own program listens, found just before. Never a name to look up. */
  readonly listening: Listening;
  readonly path: string;
  /** As the user would write it in the browser, which some apps check. */
  readonly hostHeader: string;
  readonly waitMs: number;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Loads one page from an app on this computer, and reads at most a bounded amount, in a bounded time. It sends nothing
 * of the user's: no cookies, no names or passwords.
 */
export async function loadPage({ listening, path, hostHeader, waitMs, signal }: PageToLoad): Promise<Page> {
  return new Promise<Page>((resolve, reject) => {
    const seconds = (waitMs / 1000).toLocaleString('en', { maximumFractionDigits: 1 });
    // Not "request", which VS Code replaces with its own: that one asks the user's proxy settings where to send it, and
    // this page may only ever come from this computer.
    const outgoing = new ClientRequest({
      host: listening.host,
      port: listening.port,
      path,
      method: 'GET',
      agent: false,
      headers: { host: hostHeader, accept: 'text/html, text/*;q=0.9, */*;q=0.1', 'accept-encoding': 'identity' },
      signal,
    });
    const timer = setTimeout(() => {
      outgoing.destroy(new NoPage(`The app didn't answer within ${seconds} seconds. It may be busy or stuck: read_app_output shows what it printed.`));
    }, waitMs);
    let isSettled = false;
    const settle = (page: Page | Error) => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(timer);
      outgoing.destroy();
      if (page instanceof Error) reject(page);
      else resolve(page);
    };
    outgoing.on('error', (error) => {
      settle(error instanceof NoPage || signal?.aborted === true ? error : new NoPage(`SidePiper couldn't reach the app on port ${String(listening.port)}. It may have just stopped: read_app_output shows whether it still runs.`));
    });
    outgoing.on('response', (response) => {
      const status = response.statusCode ?? 0;
      const type = (response.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      const location = response.headers.location?.slice(0, MAX_LOCATION) ?? null;
      if (!isText(type)) {
        settle({ status, type, location, text: null, isCut: false });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const done = (isCut: boolean) => {
        const text = decode(Buffer.concat(chunks), response.headers['content-type'] ?? '');
        settle({ status, type, location, text: text.slice(0, MAX_PAGE_TEXT), isCut: isCut || text.length > MAX_PAGE_TEXT });
      };
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= MAX_PAGE_BYTES) done(true);
      });
      response.on('end', () => {
        done(false);
      });
    });
    outgoing.end();
  });
}

export function statusOf(status: number): string {
  return `Status ${String(status)} (${STATUS_CODES[status] ?? 'unknown'})`;
}

function isText(type: string): boolean {
  return type === '' || type.startsWith('text/') || /json|xml|javascript|ecmascript/.test(type);
}

function decode(bytes: Buffer, contentType: string): string {
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // A name that TextDecoder doesn't know.
    return new TextDecoder().decode(bytes);
  }
}
