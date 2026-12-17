/** What the fake Claude should imitate. */
export interface Scenario {
  /** What Claude finds when it leaves the owner's own settings out. */
  readonly signIn: 'none' | 'subscription' | 'apiKey' | 'apiKeyHelper' | 'cloudProvider' | 'somethingNew';
  /** Wins over every other sign-in, unless Claude is told to leave those settings out. */
  readonly apiKeyInUserSettings?: boolean;
  /**
   * notJson: answers the sign-in question with a sentence. otherFormat: with fields SidePiper does not know.
   * hangs: never answers anything.
   */
  readonly fault?: 'notJson' | 'otherFormat' | 'hangs';
}

/** One start of the fake Claude. */
export interface Call {
  readonly pid: number;
  readonly args: readonly string[];
}
