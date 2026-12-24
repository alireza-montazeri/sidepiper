import type { HistoryItem, StepOutcome, StepStatus } from '@sidepiper/protocol';
import { INSTALLS } from '../../src/text/installs';
import { visible } from '../../src/text/visible';
import { DoneIcon, ErrorIcon, RunningIcon, StoppedIcon, WarningIcon } from '../shared/icons';

type StepItem = Extract<HistoryItem, { kind: 'step' }>;

const ICONS: Record<StepStatus, () => React.JSX.Element> = { running: RunningIcon, done: DoneIcon, failed: ErrorIcon, stopped: StoppedIcon };

/** One use of a tool, on one line. The words say how it went, so that nothing depends on the icon or its colour. */
export function Step({ step }: { readonly step: StepItem }) {
  const { status, outcome, interrupted, blocked } = step;
  // The user or the check said no, so nothing went wrong. A step that was cut off may have worked, so it is no failure either.
  const Icon = outcome === 'declined' || blocked === true ? StoppedIcon : interrupted === true ? WarningIcon : ICONS[status];
  return (
    <p className={`step ${status}`}>
      <Icon />
      <span>{describe(step)}</span>
    </p>
  );
}

function describe(step: StepItem): string {
  const { status, outcome, interrupted, missingProgram, blocked } = step;
  // The server's words, so that a path or a command can't look like another one.
  const tool = visible(step.tool);
  const target = visible(step.target);
  // Only the user can install it. Claude is told the same, so that it doesn't keep trying.
  if (status === 'failed' && missingProgram !== undefined) {
    return `${missingProgram} isn't installed on this computer, so ${target} couldn't run. Install ${INSTALLS[missingProgram]}, then ask Claude to try again.`;
  }
  const { doing, did, tried, failed } = wordsFor(tool, target, outcome);
  if (outcome === 'declined') return `You didn't allow ${doing}`;
  if (blocked === true) return `Claude's safety check didn't allow ${doing}`;
  if (interrupted === true) return `${capitalized(doing)} was cut off. It may or may not have finished, and Claude is told so.`;
  switch (status) {
    case 'running':
      return `${capitalized(doing)}…`;
    case 'done':
      return capitalized(did);
    case 'failed':
      return failed ?? `Couldn't ${tried}`;
    case 'stopped':
      return `Stopped ${doing}`;
  }
}

interface Words {
  readonly doing: string;
  readonly did: string;
  readonly tried: string;
  /** When "Couldn't" would be wrong: a command that ran, but reported a problem, failed too. */
  readonly failed?: string;
}

/** A newer server may have tools that this version doesn't know. */
function wordsFor(tool: string, target: string, outcome: StepOutcome | undefined): Words {
  switch (tool) {
    case 'read_file':
      return { doing: `reading ${target}`, did: `read ${target}`, tried: `read ${target}` };
    case 'list_files': {
      const files = target === '' || target === '.' ? 'the files of the project' : `the files in ${target}`;
      return { doing: `listing ${files}`, did: `listed ${files}`, tried: `list ${files}` };
    }
    case 'search_text':
      return { doing: `searching for '${target}'`, did: `searched for '${target}'`, tried: `search for '${target}'` };
    case 'write_file':
    case 'edit_file': {
      const verb = tool === 'write_file' ? { doing: 'writing', tried: 'write' } : { doing: 'changing', tried: 'change' };
      const did = outcome === 'created' ? `created ${target}` : outcome === 'changed' ? `changed ${target}` : `nothing to change in ${target}`;
      return { doing: `${verb.doing} ${target}`, did, tried: `${verb.tried} ${target}` };
    }
    case 'delete_file':
      return { doing: `deleting ${target}`, did: `deleted ${target}`, tried: `delete ${target}` };
    case 'run_command':
      return { doing: `running ${target}`, did: `ran ${target}`, tried: `run ${target}`, failed: `Running ${target} didn't succeed` };
    case 'start_app':
      return { doing: `starting ${target}`, did: `started ${target}`, tried: `start ${target}`, failed: `Starting ${target} didn't succeed` };
    // The ID means nothing to the user, and the card of the app shows its command.
    case 'read_app_output':
      return { doing: 'reading what an app printed', did: 'read what an app printed', tried: 'read what an app printed' };
    case 'stop_app':
      return { doing: 'stopping an app', did: 'stopped an app', tried: 'stop an app' };
    case 'check_url':
      return { doing: `checking ${target}`, did: `checked ${target}`, tried: `check ${target}` };
    case 'use_skill':
      return { doing: `using the skill ${target}`, did: `used the skill ${target}`, tried: `use the skill ${target}` };
    // On the server, unlike all the others.
    case 'read_skill_file':
      return { doing: `reading ${target}, a file of a skill`, did: `read ${target}, a file of a skill`, tried: `read ${target} as a file of a skill` };
    default:
      return { doing: `using ${tool}`, did: `used ${tool}`, tried: `use ${tool}` };
  }
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
