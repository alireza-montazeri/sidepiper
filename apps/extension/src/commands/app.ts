import { setTimeout as wait } from 'node:timers/promises';
import { listeningPorts, type Listening } from './listeningPorts';
import type { Output } from './output';
import type { ProcessTree } from './processTree';

export type AppStatus = 'starting' | 'running' | 'stopping' | 'stopped' | 'ended';

interface AppParts {
  readonly id: string;
  readonly conversation: string;
  readonly command: string;
  readonly output: Output;
  readonly tree: ProcessTree;
  readonly onChange: () => void;
}

/** How often to look for the port while start_app waits, and afterwards while there is none. */
const LOOK_OFTEN_MS = 250;
const LOOK_SELDOM_MS = 2_000;

/** An address that a program prints for this computer. The port and the path are what count. */
const PRINTED = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::(\d{1,5}))?(\/[^\s"'<>`\\]*)?/gi;

/**
 * Something that keeps running after Claude's answer, such as a web server, until someone stops it (D-84). Its address
 * comes from the ports its own programs open, never from what it prints alone, so that it can't point at another
 * program. What it prints only adds the path, or tells which of several ports is meant.
 */
export class App {
  readonly id: string;
  readonly conversation: string;
  readonly command: string;
  /** Kept as it arrives, from the start, bounded. */
  readonly output: Output;
  readonly #tree: ProcessTree;
  readonly #onChange: () => void;
  #status: AppStatus = 'starting';
  #code: number | null = null;
  #address: string | null = null;
  readonly ended: Promise<void>;

  constructor({ id, conversation, command, output, tree, onChange }: AppParts) {
    this.id = id;
    this.conversation = conversation;
    this.command = command;
    this.output = output;
    this.#tree = tree;
    this.#onChange = onChange;
    this.ended = tree.ended.then(({ code }) => {
      this.output.end();
      this.#code = code;
      this.#status = this.#status === 'stopping' ? 'stopped' : 'ended';
      onChange();
    });
    void this.#lookForAddress();
  }

  get status(): AppStatus {
    return this.#status;
  }

  /** Of an app that ended by itself. */
  get code(): number | null {
    return this.#code;
  }

  /** On this computer, built by SidePiper. Null until a program of the app listens. */
  get address(): string | null {
    return this.#address;
  }

  get isRunning(): boolean {
    return this.#status === 'starting' || this.#status === 'running';
  }

  /** Settles once the app has an address, has ended, or the time is up. */
  async settle(ms: number, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + ms;
    while (this.#status === 'starting' && this.#address === null && Date.now() < deadline && signal?.aborted !== true) await wait(LOOK_OFTEN_MS / 5);
    if (this.#status === 'starting') {
      this.#status = 'running';
      this.#onChange();
    }
  }

  /** Ends the app with everything it started, and settles once all of it has gone. */
  async stop(): Promise<void> {
    if (this.isRunning) {
      this.#status = 'stopping';
      this.#onChange();
    }
    await this.#tree.stop();
    await this.ended;
  }

  /** The ports the app's programs listen on now. */
  async listening(): Promise<Listening[]> {
    return this.isRunning ? listeningPorts(await this.#tree.pids()) : [];
  }

  /** Looks again, because an app may open its port late, or another one after a restart of its own. */
  async refreshAddress(): Promise<void> {
    const ports = await this.listening();
    const address = ports.length === 0 ? null : this.#addressFrom(ports);
    if (address === this.#address || !this.isRunning) return;
    this.#address = address;
    this.#onChange();
  }

  async #lookForAddress(): Promise<void> {
    while (this.isRunning && this.#address === null) {
      await this.refreshAddress();
      await wait(this.#status === 'starting' ? LOOK_OFTEN_MS : LOOK_SELDOM_MS);
    }
  }

  #addressFrom(listening: readonly Listening[]): string {
    const ports = new Set(listening.map(({ port }) => port));
    const printed = [...this.output.read().text.matchAll(PRINTED)].map(([, port, path]) => ({ port: Number(port ?? 80), path: path ?? '/' }));
    const meant = printed.findLast(({ port }) => ports.has(port));
    const port = meant?.port ?? Math.min(...ports);
    const address = new URL(`http://localhost:${String(port)}/`);
    // A path such as "//elsewhere" would lead to another host, so only what stays on this one is kept.
    const withPath = meant && URL.parse(meant.path, address.href);
    return withPath?.host === address.host ? `${address.origin}${withPath.pathname}${withPath.search}` : address.href;
  }
}
