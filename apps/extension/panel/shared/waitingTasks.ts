/** How many tasks wait for an answer of the user, in words. */
export function waitingTasks(needsYou: number): string {
  return needsYou === 1 ? '1 task needs you.' : `${String(needsYou)} tasks need you.`;
}
