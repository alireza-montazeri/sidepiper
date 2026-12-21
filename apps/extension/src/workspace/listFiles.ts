import { stat } from 'node:fs/promises';
import { MAX_TOOL_RESULT_LENGTH } from '@sidepiper/protocol';
import { AnswerLines, names, withNotes } from './answer';
import { Refusal, type ProjectPath } from './projectPath';
import { walk, type EntryKind } from './walk';

/** Room for the notes after the list, all of them together. */
const NOTE_ROOM = 1500;

const SHOWN: Readonly<Record<Exclude<EntryKind, 'unopened'>, (relative: string) => string>> = {
  file: (relative) => relative,
  folder: (relative) => `${relative}/`,
  offLimits: (relative) => `${relative}  (off limits)`,
  offLimitsFolder: (relative) => `${relative}/  (off limits)`,
  madeByTools: (relative) => `${relative}/  (made by tools)`,
  link: (relative) => `${relative}  (link)`,
};

/** The paths in a folder, relative to the project, as many as fit in one answer, then notes on what was left out. */
export async function listFiles(folder: ProjectPath): Promise<string> {
  if (!(await stat(folder.absolute)).isDirectory()) throw new Refusal(`${folder.relative} is a file. To see what's in it, use read_file.`);
  const shown = new AnswerLines(MAX_TOOL_RESULT_LENGTH - NOTE_ROOM);
  const kinds = new Set<EntryKind>();
  const unopened: string[] = [];
  for await (const entry of walk(folder)) {
    if (entry.kind === 'unopened') unopened.push(`${entry.relative}/`);
    else shown.add(SHOWN[entry.kind](entry.relative));
    if (shown.isFull) break;
    kinds.add(entry.kind);
  }
  if (shown.lines.length === 0 && unopened.length === 0) {
    return folder.relative === '.' ? '(The project folder is empty.)' : `(The folder "${folder.relative}" is empty.)`;
  }
  const notes: string[] = [];
  if (shown.isFull) notes.push('(The list stops here because it is long. To see more, use list_files with the path of one of the folders above.)');
  if (kinds.has('offLimits') || kinds.has('offLimitsFolder')) {
    notes.push(`(Files and folders marked "off limits" usually hold passwords or keys, or Git's own records. SidePiper doesn't let you read them.)`);
  }
  if (kinds.has('madeByTools')) {
    notes.push('(Folders marked "made by tools" hold what programs make or install, so what is in them isn\'t listed. To see inside one, use list_files with its path.)');
  }
  if (unopened.length === 1) notes.push(`(The folder ${names(unopened)} couldn't be opened, so what is in it isn't listed.)`);
  if (unopened.length > 1) notes.push(`(The folders ${names(unopened)} couldn't be opened, so what is in them isn't listed.)`);
  if (kinds.has('link')) {
    notes.push('(Entries marked "link" lead somewhere else, and the list doesn\'t follow them. To use one, give its path to list_files or read_file.)');
  }
  return withNotes(shown.lines.join('\n'), notes);
}
