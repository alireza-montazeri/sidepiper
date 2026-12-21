import type { HistoryItem, StepOutcome, StepStatus } from '@sidepiper/protocol';
import { visible } from '../../src/text/visible';
import { DoneIcon, ErrorIcon, RunningIcon, StoppedIcon } from '../shared/icons';

type StepItem = Extract<HistoryItem, { kind: 'step' }>;

const ICONS: Record<StepStatus, () => React.JSX.Element> = { running: RunningIcon, done: DoneIcon, failed: ErrorIcon, stopped: StoppedIcon };

/** One use of a tool, on one line. The words say how it went, so that nothing depends on the icon or its colour. */
export function Step({ step }: { readonly step: StepItem }) {
  const { status, outcome } = step;
  // The user said no, so nothing went wrong.
  const Icon = outcome === 'declined' ? StoppedIcon : ICONS[status];
  return (
    <p className={`step ${status}`}>
      <Icon />
      <span>{describe(step)}</span>
    </p>
  );
}

function describe({ tool, target, status, outcome }: StepItem): string {
  const { doing, did, tried } = wordsFor(tool, target, outcome);
  if (outcome === 'declined') return `You didn't allow ${doing}`;
  switch (status) {
    case 'running':
      return `${capitalized(doing)}…`;
    case 'done':
      return capitalized(did);
    case 'failed':
      return `Couldn't ${tried}`;
    case 'stopped':
      return `Stopped ${doing}`;
  }
}

/** A newer server may have tools that this version doesn't know. */
function wordsFor(tool: string, target: string, outcome: StepOutcome | undefined): { doing: string; did: string; tried: string } {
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
      const file = visible(target);
      const verb = tool === 'write_file' ? { doing: 'writing', tried: 'write' } : { doing: 'changing', tried: 'change' };
      const did = outcome === 'created' ? `created ${file}` : outcome === 'changed' ? `changed ${file}` : `nothing to change in ${file}`;
      return { doing: `${verb.doing} ${file}`, did, tried: `${verb.tried} ${file}` };
    }
    case 'delete_file': {
      const file = visible(target);
      return { doing: `deleting ${file}`, did: `deleted ${file}`, tried: `delete ${file}` };
    }
    default:
      return { doing: `using ${tool}`, did: `used ${tool}`, tried: `use ${tool}` };
  }
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
