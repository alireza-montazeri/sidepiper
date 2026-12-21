/** Small drawings beside a message that says the same in words, so a screen reader can skip them. */
function Icon({ name, path }: { readonly name: string; readonly path: string }) {
  return (
    <svg className={`icon ${name}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export const ErrorIcon = () => <Icon name="error" path="M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13zM5.5 5.5l5 5M10.5 5.5l-5 5" />;

export const WarningIcon = () => <Icon name="warning" path="M8 1.8L14.8 14H1.2zM8 6v4M8 11.4v1" />;

export const DoneIcon = () => <Icon name="done" path="M3 8.5l3.2 3.2L13 4.8" />;

export const RunningIcon = () => <Icon name="running" path="M8 4.5v3.5l2.3 1.4M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13z" />;

export const StoppedIcon = () => <Icon name="stopped" path="M4.5 4.5h7v7h-7z" />;
