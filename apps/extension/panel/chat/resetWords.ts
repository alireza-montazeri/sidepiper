/** When a usage limit resets, in the user's own time and format. The day is left out if it is today. */
export function resetWords(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const isToday = date.toDateString() === new Date(now).toDateString();
  const when = isToday ? `at ${time}` : `on ${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}, at ${time}`;
  // An entry stays in the conversation, and is read again later.
  return at > now ? `It resets ${when}.` : `It has reset since, ${when}.`;
}
