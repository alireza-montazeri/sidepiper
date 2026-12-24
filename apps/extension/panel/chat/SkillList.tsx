import { commandIn, SkillNameSchema, type Skill } from '@sidepiper/protocol';
import { useEffect, useId, useRef, useState } from 'react';
import { skillsLike, skillStartedBy } from '../../src/chat/skills';
import { visible } from '../../src/text/visible';

/** The list that "/" opens in the message box, while the user is still typing the first word. */
export interface OpenSkillList {
  readonly id: string;
  readonly skills: readonly Skill[];
  /** The one that Enter and Tab choose. */
  readonly marked: Skill;
}

/**
 * The text is what the box holds. The list opens and closes with it, unless the user closed it: then it stays closed
 * until the box holds something else than the start of a command.
 */
export function useSkillList(text: string, skills: readonly Skill[], canOpen: boolean) {
  const id = useId();
  const [position, setPosition] = useState(0);
  const [seenText, setSeenText] = useState(text);
  const [isClosed, setIsClosed] = useState(false);
  const typed = /^\/(\S*)$/.exec(text)?.[1];

  if (text !== seenText) {
    setSeenText(text);
    setPosition(0);
    if (typed === undefined) setIsClosed(false);
  }
  const found = typed === undefined || isClosed || !canOpen ? [] : skillsLike(typed, skills);
  // The server can offer fewer after a new connection, while the list is open.
  const marked = found[Math.min(position, found.length - 1)];
  const list: OpenSkillList | null = marked ? { id, skills: found, marked } : null;
  return {
    list,
    /** To the next one, or with -1 to the one before, and round at the ends. */
    move: (by: 1 | -1) => {
      setPosition((Math.min(position, found.length - 1) + by + found.length) % found.length);
    },
    close: () => {
      setIsClosed(true);
    },
  };
}

export function optionId(list: OpenSkillList): string {
  return `${list.id}-${list.marked.name}`;
}

export function SkillList({ list, onChoose }: { readonly list: OpenSkillList; readonly onChoose: (skill: Skill) => void }) {
  const markedOption = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // Not there in the browser that the tests draw in.
    (markedOption.current as Partial<HTMLElement> | null)?.scrollIntoView?.({ block: 'nearest' });
  }, [list.marked]);
  return (
    <ul id={list.id} className="skill-list" role="listbox" aria-label="Skills">
      {list.skills.map((skill) => {
        const isMarked = skill === list.marked;
        return (
          <li
            key={skill.name}
            ref={isMarked ? markedOption : undefined}
            id={`${list.id}-${skill.name}`}
            role="option"
            aria-selected={isMarked}
            // The keyboard stays in the message box.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              onChoose(skill);
            }}
          >
            <span className="skill-name">/{skill.name}</span> <span className="skill-description">{visible(skill.description)}</span>
          </li>
        );
      })}
    </ul>
  );
}

interface SkillNoteProps {
  readonly text: string;
  readonly skills: readonly Skill[];
  readonly list: OpenSkillList | null;
  /** False while Claude works, for example. Enter only fills in the name then. */
  readonly canSend: boolean;
}

/** What will become of a text that starts with "/". */
export function SkillNote(props: SkillNoteProps) {
  return (
    // Always there, because a screen reader only announces what changes inside it.
    <p className="composer-note" role="status" aria-label="Skill">
      {noteOn(props)}
    </p>
  );
}

function noteOn({ text, skills, list, canSend }: SkillNoteProps): string {
  if (list) return `${list.skills.length} ${list.skills.length === 1 ? 'skill' : 'skills'}. ${canSend ? 'Enter starts the marked one, Tab lets you add to it.' : 'Enter puts the marked one in the box.'}`;
  const skill = skillStartedBy(text, skills);
  if (skill) return `Starts the skill ${skill.name}.${skill.hint === '' ? '' : ` You can add: ${visible(skill.hint)}`}`;
  const command = commandIn(text);
  // Something like "/etc/hosts" is a path.
  if (skills.length === 0 || command === undefined || !SkillNameSchema.safeParse(command).success) return '';
  return `No skill is called ${command} here, so Claude gets this as plain text.`;
}
