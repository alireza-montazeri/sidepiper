import { useId } from 'react';
import type { FolderStatus } from '../../src/panel/messages';
import { tell } from '../host';

const EXPLANATIONS = {
  noFolder: {
    title: 'Open a folder first',
    text: 'Here Claude works on the folder that is open in VS Code, and no folder is open.',
    button: 'Open folder',
    action: 'openFolder',
  },
  notLocal: {
    title: "This folder isn't on this computer",
    text: "Claude can't reach it from here. Open a folder on this computer to work on its files.",
    button: 'Open folder',
    action: 'openFolder',
  },
  restricted: {
    title: "VS Code doesn't trust this folder yet",
    text: "Until it does, Claude can't read it. If you know where its files come from, trust it.",
    button: 'Trust this folder…',
    action: 'manageTrust',
  },
} as const;

/** Takes the place of the Code tab's conversation while Claude can't work on the folder, and helps to change that. */
export function FolderNeeded({ why }: { readonly why: Exclude<FolderStatus, 'ready'> }) {
  const { title, text, button, action } = EXPLANATIONS[why];
  const titleId = useId();
  return (
    <section className="folder-needed" aria-labelledby={titleId}>
      <h2 id={titleId}>{title}</h2>
      <p>{text}</p>
      <button
        type="button"
        onClick={() => {
          tell({ type: action });
        }}
      >
        {button}
      </button>
      <p>Chat works without it.</p>
    </section>
  );
}
