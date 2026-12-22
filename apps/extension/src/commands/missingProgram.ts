import { accessSync, constants, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { MissingProgramSchema, type MissingProgram } from '@sidepiper/protocol';

/**
 * What the shell ends with when it can't find a program. cmd.exe on Windows 11 build 26300 ends with 1, not the 9009
 * that older builds give (DESIGN section 11), and many programs end with 1 too. So the code alone proves nothing, and
 * the program is also looked for where the shell would look.
 */
const NOT_FOUND: Readonly<Record<'windows' | 'other', readonly number[]>> = { windows: [1, 9009], other: [127] };

/**
 * The program a failed command needed and the user's computer doesn't have, if SidePiper can say what to install for
 * it. Only the command's first word counts, because only that one is certainly a program. Null for anything else.
 */
export function missingProgram(command: string, code: number | null, environment: Readonly<Record<string, string>>, system = process.platform): MissingProgram | null {
  const isWindows = system === 'win32';
  if (code === null || !NOT_FOUND[isWindows ? 'windows' : 'other'].includes(code)) return null;
  const word = firstWord(command, isWindows);
  const program = MissingProgramSchema.safeParse(word).data;
  if (program === undefined) return null;
  return isFound(program, environment, isWindows) ? null : program;
}

/** As the shell reads it, without quotes, and on Windows without case or an ending such as ".exe". */
function firstWord(command: string, isWindows: boolean): string {
  const [word = ''] = command.trim().split(/\s/, 1);
  const bare = word.replaceAll('"', '');
  return isWindows ? bare.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '') : bare;
}

/** Looks in each folder of PATH, as the shell would. SidePiper's commands don't look in the project folder first (D-88). */
function isFound(program: string, environment: Readonly<Record<string, string>>, isWindows: boolean): boolean {
  // Windows ignores the case of a variable's name.
  const valueOf = (name: string) => Object.entries(environment).find(([key]) => (isWindows ? key.toUpperCase() === name : key === name))?.[1] ?? '';
  const endings = isWindows ? (valueOf('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const folder of valueOf('PATH').split(isWindows ? ';' : ':')) {
    if (folder === '') continue;
    for (const ending of endings) {
      if (isProgram(join(folder.replaceAll('"', ''), `${program}${ending}`), isWindows)) return true;
    }
  }
  return false;
}

function isProgram(file: string, isWindows: boolean): boolean {
  try {
    // lstat, because the Python that Windows offers to install from its store is a link that can't be read.
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry || entry.isDirectory()) return false;
    if (!isWindows) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
