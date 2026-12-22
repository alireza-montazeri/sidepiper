import type { MissingProgram } from '@sidepiper/protocol';

/** What the user installs to get each program. npm and npx come with Node.js, and pip with Python. */
export const INSTALLS: Readonly<Record<MissingProgram, string>> = {
  node: 'Node.js',
  npm: 'Node.js',
  npx: 'Node.js',
  python: 'Python',
  python3: 'Python',
  py: 'Python',
  pip: 'Python',
  pip3: 'Python',
};
