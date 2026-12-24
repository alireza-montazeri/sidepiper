import { isFullModelName, type SessionSummary } from '@sidepiper/protocol';
import { NOTHING_OFFERED, type Offer } from '../connection/offer';
import type { ChoiceView } from '../panel/messages';
import { NEW, type Chosen, type Drafts, type Kept } from './drafts';
import { mayCostExtra } from './models';

/** What was chosen last, in any folder. New conversations start with it. */
export interface LastChoice {
  readonly model: Kept<string | null>;
  readonly effort: Kept<string | null>;
}

/** Can use up a plan quickly, so it counts for one conversation only, as in Claude Code itself. */
const MOST_EFFORT = 'max';

/** Which model and effort the next message of each conversation of one message box uses. */
export class Choices {
  readonly #drafts: Drafts;
  readonly #last: LastChoice;
  #offer = NOTHING_OFFERED;

  constructor(drafts: Drafts, last: LastChoice) {
    this.#drafts = drafts;
    this.#last = last;
  }

  /** Call after every change of the connection. */
  useOffer(offer: Offer): void {
    this.#offer = offer;
  }

  /** The session is what the server says of the conversation with this key. A new one has none yet. */
  view(key: string, session: SessionSummary | undefined): ChoiceView {
    const { models, otherModels, efforts = [] } = this.#offer;
    const last = this.#last.model.load();
    return {
      models: [...models],
      otherModels: [...(otherModels ?? [])],
      takesNames: otherModels !== undefined,
      model: this.#model(key, session),
      unofferedModel: key === NEW && last !== null && models.length > 0 && !this.#offersModel(last) ? last : null,
      efforts: [...efforts],
      effort: this.#effort(key, session),
    };
  }

  /** What the next message uses, in a new conversation or an open one. A server that knows no effort isn't told any. */
  forNext(key: string, session: SessionSummary | undefined): Chosen {
    const model = this.#model(key, session);
    const effort = this.#effort(key, session);
    return { ...(model !== null && { model }), ...(effort !== null && { effort }) };
  }

  /** The part of it that this conversation doesn't have yet. */
  changesTo(session: SessionSummary | undefined, { model, effort }: Chosen): Chosen {
    return {
      ...(model !== undefined && model !== session?.model && { model }),
      ...(effort !== undefined && effort !== this.#effortOf(session) && { effort }),
    };
  }

  /** Counts from the next message of that conversation, and for new conversations from now on unless it can get expensive. */
  choose(key: string, session: SessionSummary | undefined, { model, effort }: Chosen): void {
    if (model !== undefined && this.#offersModel(model)) {
      if (!mayCostExtra(model)) this.#last.model.save(model);
      this.#drafts.choose(key, { model: model === this.#usualModel(key, session) ? undefined : model });
    }
    if (effort !== undefined && this.#offersEffort(effort)) {
      if (effort !== MOST_EFFORT) this.#last.effort.save(effort);
      this.#drafts.choose(key, { effort: effort === this.#usualEffort(key, session) ? undefined : effort });
    }
  }

  #offersModel(model: string): boolean {
    const { models, otherModels } = this.#offer;
    return models.includes(model) || (otherModels !== undefined && (otherModels.includes(model) || isFullModelName(model)));
  }

  #offersEffort(effort: string): boolean {
    return this.#offer.efforts?.includes(effort) === true;
  }

  /** Null until the server has said which models it offers, or which one this conversation has. */
  #model(key: string, session: SessionSummary | undefined): string | null {
    const { model } = this.#drafts.chosenFor(key);
    return model !== undefined && this.#offersModel(model) ? model : this.#usualModel(key, session);
  }

  /** Without a choice for this conversation: its own, or for a new one the last choice, if the server still offers it. */
  #usualModel(key: string, session: SessionSummary | undefined): string | null {
    if (key !== NEW) return session?.model ?? null;
    const last = this.#last.model.load();
    return last !== null && this.#offersModel(last) ? last : (this.#offer.models[0] ?? null);
  }

  /** Null as for the model, and with a server that knows no effort. */
  #effort(key: string, session: SessionSummary | undefined): string | null {
    const { effort } = this.#drafts.chosenFor(key);
    return effort !== undefined && this.#offersEffort(effort) ? effort : this.#usualEffort(key, session);
  }

  #usualEffort(key: string, session: SessionSummary | undefined): string | null {
    if (key !== NEW) return this.#effortOf(session);
    const last = this.#last.effort.load();
    return last !== null && this.#offersEffort(last) ? last : (this.#offer.efforts?.[0] ?? null);
  }

  #effortOf(session: SessionSummary | undefined): string | null {
    const { efforts } = this.#offer;
    return session && efforts ? (session.effort ?? efforts[0] ?? null) : null;
  }
}
