import { MAX_EVENT_LENGTH, ServerEventSchema, type ServerEvent } from '@sidepiper/protocol';
import { parseJson } from './parseJson';

/** Just above the largest event an honest server sends. More would only fill the memory and hold up VS Code. */
const MAX_LINE_LENGTH = MAX_EVENT_LENGTH;

/** Puts events back together from text that arrives in pieces of any size. The server writes each event on one line. */
export class EventReader {
  #line = '';
  #isTooLong = false;

  /** Leaves out whatever it can't understand, because one bad event is no reason to lose the connection. */
  read(text: string): ServerEvent[] {
    const events: ServerEvent[] = [];
    const [first = '', ...others] = text.split('\n');
    this.#add(first);
    for (const next of others) {
      const event = this.#finishLine();
      if (event) events.push(event);
      this.#add(next);
    }
    return events;
  }

  #add(text: string): void {
    this.#isTooLong ||= this.#line.length + text.length > MAX_LINE_LENGTH;
    this.#line = this.#isTooLong ? '' : this.#line + text;
  }

  #finishLine(): ServerEvent | undefined {
    const line = this.#line;
    this.#line = '';
    this.#isTooLong = false;
    return line.startsWith('data:') ? ServerEventSchema.safeParse(parseJson(line.slice('data:'.length))).data : undefined;
  }
}
