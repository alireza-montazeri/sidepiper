import { tell } from '../host';

/** The extension makes the details and puts them on the clipboard, because only it knows what to leave out. */
export function CopyDetails() {
  return (
    <button
      type="button"
      className="secondary"
      onClick={() => {
        tell({ type: 'copyDetails' });
      }}
    >
      Copy details for support
    </button>
  );
}
