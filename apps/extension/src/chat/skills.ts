import { commandIn, type Skill } from '@sidepiper/protocol';

/** The skill that a message with this text starts (D-128). Undefined for any other text, also one like "/config". */
export function skillStartedBy(text: string, skills: readonly Skill[]): Skill | undefined {
  const command = commandIn(text);
  return skills.find(({ name }) => name === command);
}

/** Those whose name holds what was typed: first the ones that start with it, then the ones with a later word that does. */
export function skillsLike(typed: string, skills: readonly Skill[]): Skill[] {
  const sought = typed.toLowerCase();
  const rankOf = ({ name }: Skill) => {
    const text = name.toLowerCase();
    if (text.startsWith(sought)) return 0;
    if (text.split(/[:._-]/).some((word) => word.startsWith(sought))) return 1;
    return text.includes(sought) ? 2 : 3;
  };
  return [0, 1, 2].flatMap((rank) => skills.filter((skill) => rankOf(skill) === rank));
}
