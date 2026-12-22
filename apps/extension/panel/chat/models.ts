import { visible } from '../../src/text/visible';

/** The models SidePiper knows, with what sets them apart. A server may offer others, which show by their plain name. */
const KNOWN = new Map([
  ['sonnet', { name: 'Sonnet', about: 'balanced, for most things' }],
  ['opus', { name: 'Opus', about: 'the most capable, uses more of your plan' }],
  ['haiku', { name: 'Haiku', about: 'the fastest, for quick questions' }],
]);

/** For the list to choose from. */
export function describeModel(model: string): string {
  const known = KNOWN.get(model);
  return known ? `${known.name}: ${known.about}` : visible(model);
}

/** For a sentence. */
export function nameModel(model: string): string {
  return KNOWN.get(model)?.name ?? visible(model);
}
