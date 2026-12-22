import { posix, win32 } from 'node:path';

/**
 * Set by VS Code and Electron for SidePiper itself. Passed on, ELECTRON_RUN_AS_NODE makes a program that VS Code built
 * run as plain Node.js, and the others describe VS Code's own processes. NODE_OPTIONS can make every Node.js program
 * load code first. SIDEPIPER_ belongs to SidePiper's own way of running commands.
 */
const LEFT_OUT = /^(?:ELECTRON_|VSCODE_|CHROME_CRASHPAD_|SIDEPIPER_)|^NODE_OPTIONS$/i;

/**
 * What a command gets: the user's own variables, without VS Code's, and with what makes output readable for Claude. A
 * folder in PATH that isn't a whole path, such as ".", would let a file in the project take the place of an installed
 * program, which the card would still name as that program (D-88).
 */
export function commandEnvironment(given: NodeJS.ProcessEnv, system: NodeJS.Platform = process.platform): Record<string, string> {
  const isWindows = system === 'win32';
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(given)) {
    if (value === undefined || LEFT_OUT.test(name)) continue;
    environment[name] = name.toUpperCase() === 'PATH' ? wholePathsOnly(value, isWindows) : value;
  }
  return {
    ...environment,
    // Colours would reach Claude as codes, and a browser that a command opens by itself would surprise the user.
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    BROWSER: 'none',
    // Python otherwise holds back what it prints for as long as nobody reads it in a terminal, and on Windows it writes
    // letters as the old code page has them.
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    // Windows looks for a program in the folder itself before PATH, unless this is set. cmd.exe honours it.
    ...(isWindows && { NoDefaultCurrentDirectoryInExePath: '1' }),
  };
}

function wholePathsOnly(path: string, isWindows: boolean): string {
  const separator = isWindows ? ';' : ':';
  const paths = isWindows ? win32 : posix;
  return path
    .split(separator)
    // On Windows "\tools" is a whole path only on the drive of the folder a program runs in.
    .filter((folder) => paths.isAbsolute(folder.replaceAll('"', '')) && !(isWindows && /^[\\/](?![\\/])/.test(folder)))
    .join(separator);
}
