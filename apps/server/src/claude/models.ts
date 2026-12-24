import { isFullModelName } from '@sidepiper/protocol';

/** The models most people need, under the short names that Claude Code accepts, each for its newest version. The first one is the default. */
export const MODELS = ['sonnet', 'opus', 'haiku'] as const;

/** Those to choose from below them. Any other is taken by its full name too. */
export const OTHER_MODELS = ['fable', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8'] as const;

export function isOfferedModel(model: string): boolean {
  return [...MODELS, ...OTHER_MODELS].some((offered) => offered === model) || isFullModelName(model);
}

/** Leaves it to Claude Code, which knows what suits each model. */
export const DEFAULT_EFFORT = 'default';

/** How hard Claude thinks, from least to most, as Claude Code calls it. For a level that a model doesn't have, it takes the next lower one. */
export const EFFORTS = [DEFAULT_EFFORT, 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export function isOfferedEffort(effort: string): boolean {
  return EFFORTS.some((offered) => offered === effort);
}

/** What a conversation uses. Both become arguments for Claude Code, so only what is offered gets this far. */
export interface Choice {
  readonly model: string;
  readonly effort: string;
}
