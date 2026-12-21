import type { HistoryItem, StepStatus } from '@sidepiper/protocol';
import { DoneIcon, ErrorIcon, RunningIcon, StoppedIcon } from '../shared/icons';

type StepItem = Extract<HistoryItem, { kind: 'step' }>;

const ICONS: Record<StepStatus, () => React.JSX.Element> = { running: RunningIcon, done: DoneIcon, failed: ErrorIcon, stopped: StoppedIcon };

/** One use of a tool, on one line. The words say how it went, so that nothing depends on the icon or its colour. */
export function Step({ step }: { readonly step: StepItem }) {
  const { status } = step;
  const Icon = ICONS[status];
  return (
    <p className={`step ${status}`}>
      <Icon />
      <span>{describe(step)}</span>
    </p>
  );
}

function describe({ tool, target, status }: StepItem): string {
  const { doing, did, tried } = wordsFor(tool, target);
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
function wordsFor(tool: string, target: string): { doing: string; did: string; tried: string } {
  switch (tool) {
    case 'read_file':
      return { doing: `reading ${target}`, did: `read ${target}`, tried: `read ${target}` };
    case 'list_files': {
      const files = target === '' || target === '.' ? 'the files of the project' : `the files in ${target}`;
      return { doing: `listing ${files}`, did: `listed ${files}`, tried: `list ${files}` };
    }
    case 'search_text':
      return { doing: `searching for '${target}'`, did: `searched for '${target}'`, tried: `search for '${target}'` };
    default:
      return { doing: `using ${tool}`, did: `used ${tool}`, tried: `use ${tool}` };
  }
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
