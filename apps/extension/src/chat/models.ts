import { visible } from '../text/visible';

const FAMILIES = new Map([
  ['sonnet', { name: 'Sonnet', about: 'balanced, for most things' }],
  ['opus', { name: 'Opus', about: 'for hard work, uses more of your plan' }],
  ['haiku', { name: 'Haiku', about: 'the fastest, for quick questions' }],
  ['fable', { name: 'Fable', about: 'the most capable, may cost extra' }],
]);

/** Such as "claude-opus-5-5". Any other name, such as one with a date, shows as it is. */
const VERSION = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$/;

/** The models that a Claude plan may not cover. SidePiper can only know them by name (D-125). */
const MAY_COST_EXTRA = /fable|mythos/;

/** Whether Claude may be charged on top of the plan for this model. */
export function mayCostExtra(model: string): boolean {
  return MAY_COST_EXTRA.test(model);
}

/** For the list to choose from. A short name always means the newest version. A server may offer models that SidePiper doesn't know. */
export function describeModel(model: string): string {
  const family = FAMILIES.get(model);
  if (family) return `${family.name}: ${family.about}`;
  return mayCostExtra(model) ? `${nameModel(model)}: may cost extra` : nameModel(model);
}

/** For a sentence. */
export function nameModel(model: string): string {
  const [, family = model, major, minor] = VERSION.exec(model) ?? [];
  const name = FAMILIES.get(family)?.name;
  if (name === undefined) return visible(model);
  return major === undefined ? name : `${name} ${major}${minor === undefined ? '' : `.${minor}`}`;
}

/** As Claude Code calls them, from least to most. A server may offer one that SidePiper doesn't know. */
const EFFORTS = new Map([
  // As in Claude Code's own "/effort auto": no fixed level.
  ['default', 'Auto effort: what suits the model'],
  ['low', 'Low effort: quick, uses less of your plan'],
  ['medium', 'Medium effort: for everyday work'],
  ['high', 'High effort: careful, for tricky work'],
  ['xhigh', 'Extra high effort: thinks longer, uses more of your plan'],
  ['max', 'Max effort: the most thorough, for one conversation'],
]);

export function describeEffort(effort: string): string {
  return EFFORTS.get(effort) ?? visible(effort);
}
