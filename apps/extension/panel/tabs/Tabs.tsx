import { useRef, useState, type KeyboardEvent } from 'react';
import * as z from 'zod';
import { Conversation } from '../chat/Conversation';
import { loadDraft, saveDraft } from '../host';

const TabSchema = z.enum(['chat', 'code', 'agents']);
type Tab = z.infer<typeof TabSchema>;

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'code', label: 'Code' },
  { id: 'agents', label: 'Agents' },
];

/** Chat, Code and Agents. The arrow keys move between them, as in every other list of tabs. */
export function Tabs() {
  const [selected, setSelected] = useState<Tab>(() => TabSchema.catch('chat').parse(loadDraft('tab')));
  const buttons = useRef(new Map<Tab, HTMLButtonElement>());

  const select = (tab: Tab) => {
    setSelected(tab);
    saveDraft('tab', tab);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const index = TABS.findIndex(({ id }) => id === selected);
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: TABS.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const tab = TABS[(next + TABS.length) % TABS.length];
    if (!tab) return;
    select(tab.id);
    buttons.current.get(tab.id)?.focus();
  };

  return (
    <>
      <div className="tabs" role="tablist" aria-label="SidePiper" onKeyDown={onKeyDown}>
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            ref={(button) => {
              if (button) buttons.current.set(id, button);
            }}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={selected === id}
            aria-controls={`tab-panel-${id}`}
            tabIndex={selected === id ? 0 : -1}
            onClick={() => {
              select(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {/* Chat stays drawn while hidden, so that switching back keeps its place and what was typed. */}
      <div className="tab-panel chat" role="tabpanel" id="tab-panel-chat" aria-labelledby="tab-chat" hidden={selected !== 'chat'}>
        <Conversation isShown={selected === 'chat'} />
      </div>
      <div className="tab-panel" role="tabpanel" id="tab-panel-code" aria-labelledby="tab-code" hidden={selected !== 'code'}>
        <p className="not-yet">Here Claude will work on the files of your project. This comes in a later version of SidePiper.</p>
      </div>
      <div className="tab-panel" role="tabpanel" id="tab-panel-agents" aria-labelledby="tab-agents" hidden={selected !== 'agents'}>
        <p className="not-yet">Here you will follow work that Claude does in the background. This comes in a later version of SidePiper.</p>
      </div>
    </>
  );
}
