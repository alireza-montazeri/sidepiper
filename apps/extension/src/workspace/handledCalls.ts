import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MAX_TOOL_RESULT_LENGTH, StepOutcomeSchema } from '@sidepiper/protocol';
import * as z from 'zod';
import { parseJson } from '../connection/parseJson';
import { codeOf, isMissing } from './projectFiles';
import { Refusal } from './projectPath';
import type { ToolOutcome } from './workspaceTools';

/** Far longer than Claude Code waits for a call, so that a call offered again is never carried out a second time. */
const KEPT_FOR_MS = 30 * 24 * 60 * 60 * 1000;

const OutcomeSchema = z.object({
  text: z.string().max(MAX_TOOL_RESULT_LENGTH),
  isError: z.boolean(),
  outcome: StepOutcomeSchema.optional(),
  interrupted: z.literal(true).optional(),
});

const CallSchema = z.object({
  id: z.string(),
  /** The address of the server that asked for it. What one server asked for means nothing to another. */
  server: z.string(),
  conversation: z.string(),
  tool: z.string(),
  /** When it began, in milliseconds since 1970. */
  at: z.number(),
  /** Null until it has ended, and again once the server has it, so that what a command printed doesn't stay. */
  result: OutcomeSchema.nullable(),
  /** The server has the result, or no longer waits for it. */
  isOver: z.boolean(),
});
export type HandledCall = Readonly<z.infer<typeof CallSchema>>;

const RecordSchema = z.object({ version: z.literal(1), calls: z.array(CallSchema) });

/** What a record that can't be read is renamed to, next to it, before a new one takes its place. */
const DAMAGED = 'handled-calls.damaged-';

/**
 * Every call that changes or runs something on this computer, noted on the disk before it is carried out, with its
 * result once it has ended. So a call that the server offers again, also after VS Code has started again, is never
 * carried out a second time. Calls that only read aren't noted. Doesn't use VS Code, so it can be tested alone.
 */
export class HandledCalls {
  readonly #file: string;
  readonly #calls: Map<string, HandledCall>;
  /** The end of the last write. Each write has everything, so they go one at a time. */
  #last: Promise<unknown> = Promise.resolve();

  private constructor(
    file: string,
    calls: readonly HandledCall[],
    /** The record from before couldn't be read, so what was being done when VS Code last ended is unknown. */
    readonly wasDamaged: boolean,
  ) {
    this.#file = file;
    this.#calls = new Map(calls.map((call) => [keyOf(call.server, call.id), call]));
  }

  /** Never fails. A record that can't be read is set aside, and an empty one takes its place. */
  static async open(file: string): Promise<HandledCalls> {
    await forgetDamaged(dirname(file));
    const text = await readFile(file, 'utf8').catch((error: unknown) => (isMissing(error) ? null : ''));
    if (text === null) return new HandledCalls(file, [], false);
    const { data } = RecordSchema.safeParse(parseJson(text));
    if (data) return new HandledCalls(file, data.calls.filter(isRecent), false);
    // Kept, in case someone wants to see what it held. If that fails too, the new record writes over it.
    await rename(file, join(dirname(file), `${DAMAGED}${randomUUID()}.json`)).catch(() => undefined);
    return new HandledCalls(file, [], true);
  }

  /** A call belongs to its server: another server may use the same ID for a call of its own. */
  find(server: string, id: string): HandledCall | undefined {
    return this.#calls.get(keyOf(server, id));
  }

  /**
   * Call at the moment of acting, after every question. Once this returns, the call is on the disk. Throws a Refusal if it
   * can't be noted, and then nothing may be done.
   */
  async begin(call: Pick<HandledCall, 'id' | 'server' | 'conversation' | 'tool'>): Promise<void> {
    const key = keyOf(call.server, call.id);
    if (this.#calls.has(key)) return;
    this.#calls.set(key, { ...call, at: Date.now(), result: null, isOver: false });
    try {
      await this.#save();
    } catch (error) {
      this.#calls.delete(key);
      throw new Refusal(
        `SidePiper couldn't note on the user's computer that it was doing this, so it wasn't done (the system said ${codeOf(error) ?? 'nothing more'}). Ask the user to check that the drive with VS Code's data has space.`,
      );
    }
  }

  /**
   * A call that was begun has ended. Never fails, because it is called while a change still holds its file. If this can't
   * be noted, the call counts as interrupted after a restart.
   */
  async end(server: string, id: string, result: ToolOutcome): Promise<void> {
    const key = keyOf(server, id);
    const call = this.#calls.get(key);
    if (call?.isOver !== false || call.result !== null) return;
    // Results are cut to fit before they get here. One that still doesn't fit isn't noted rather than lost.
    const { data } = OutcomeSchema.safeParse(result);
    if (!data) return;
    this.#calls.set(key, { ...call, result: data });
    await this.#save().catch(() => undefined);
  }

  /** The server has the result, or no longer waits for it. Only the ID stays. */
  async over(server: string, id: string): Promise<void> {
    const key = keyOf(server, id);
    const call = this.#calls.get(key);
    if (!call || call.isOver) return;
    this.#calls.set(key, { ...call, result: null, isOver: true });
    await this.#save().catch(() => undefined);
  }

  /** The calls of this server that haven't ended for it yet. */
  open(server: string): HandledCall[] {
    return [...this.#calls.values()].filter((call) => call.server === server && !call.isOver);
  }

  /** Written next to the last one first, so that an end halfway leaves a whole one. */
  #save(): Promise<void> {
    const write = async () => {
      for (const [id, call] of this.#calls) if (!isRecent(call)) this.#calls.delete(id);
      await mkdir(dirname(this.#file), { recursive: true, mode: 0o700 });
      const record: z.infer<typeof RecordSchema> = { version: 1, calls: [...this.#calls.values()] };
      await writeFile(`${this.#file}.new`, JSON.stringify(record), { mode: 0o600, flush: true });
      await rename(`${this.#file}.new`, this.#file);
    };
    const written = this.#last.then(write);
    this.#last = written.catch(() => undefined);
    return written;
  }
}

function keyOf(server: string, id: string): string {
  return JSON.stringify([server, id]);
}

/**
 * A record set aside may hold what commands printed and text from files, so it goes once a call it held could no longer
 * be offered again. Only SidePiper's own names, and never a failure: it is tried again at the next start.
 */
async function forgetDamaged(folder: string): Promise<void> {
  const names = await readdir(folder).catch(() => []);
  for (const name of names) {
    if (!name.startsWith(DAMAGED) || !name.endsWith('.json')) continue;
    const file = join(folder, name);
    const { mtimeMs } = await stat(file).catch(() => ({ mtimeMs: Date.now() }));
    if (Date.now() - mtimeMs > KEPT_FOR_MS) await rm(file, { force: true }).catch(() => undefined);
  }
}

function isRecent({ at }: HandledCall): boolean {
  return Date.now() - at < KEPT_FOR_MS;
}
