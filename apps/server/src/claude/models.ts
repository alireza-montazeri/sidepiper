/** The models a user can choose, under the short names that Claude Code accepts. The first one is the default. */
export const MODELS = ['sonnet', 'opus', 'haiku'] as const;

export function isOffered(model: string): boolean {
  return MODELS.some((offered) => offered === model);
}
