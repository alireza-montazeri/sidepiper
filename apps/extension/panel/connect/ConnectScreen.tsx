import { useState, type ComponentProps } from 'react';
import type { ConnectForm } from '../../src/panel/messages';
import { tell } from '../host';
import { ErrorIcon } from '../shared/icons';
import { ProblemText } from '../shared/ProblemText';
import { loadTypedAddress, saveTypedAddress } from './typedAddress';

const PROBLEM_ID = 'connect-problem';

export function ConnectScreen({ form }: { readonly form: ConnectForm }) {
  const [address, setAddress] = useState(() => loadTypedAddress(form.address) ?? form.address);
  // Only ever here. Anything saved for the panel ends up in a file.
  const [key, setKey] = useState('');
  // Every answer from the extension is a new form, so this covers the moment until the answer arrives.
  const [sentFrom, setSentFrom] = useState<ConnectForm | null>(null);
  const isConnecting = form.isConnecting || sentFrom === form;
  const problem = isConnecting ? null : form.problem;

  return (
    <form
      className="connect"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isConnecting) return;
        setSentFrom(form);
        tell({ type: 'connect', address, key });
      }}
    >
      <h2>Connect to your server</h2>
      <p>Enter the address and access key you got when the server was set up. You only need to do this once.</p>

      <Field
        id="address"
        label="Server address"
        value={address}
        onValue={(typed) => {
          setAddress(typed);
          saveTypedAddress(form.address, typed);
        }}
        readOnly={isConnecting}
        hasProblem={problem?.field === 'address'}
        placeholder="my-server.com"
        inputMode="url"
        // Only "Change server" leads here with a way back, and that button is gone now. The focus has to go somewhere.
        autoFocus={form.canCancel}
      />
      <Field
        id="key"
        label="Access key"
        type="password"
        value={key}
        onValue={setKey}
        readOnly={isConnecting}
        hasProblem={problem?.field === 'key'}
      />

      {/* Always there, because a screen reader only announces what changes inside it. */}
      <div id={PROBLEM_ID} role="alert">
        {problem && (
          <>
            <ErrorIcon />
            <ProblemText problem={problem} />
          </>
        )}
      </div>

      {/* Not "disabled", which would take the keyboard focus away in the middle of the form. */}
      <button type="submit" aria-disabled={isConnecting}>
        {isConnecting ? 'Connecting…' : 'Connect'}
      </button>
      {form.canCancel && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            tell({ type: 'cancelConnect' });
          }}
        >
          Cancel
        </button>
      )}
    </form>
  );
}

interface FieldProps extends Omit<ComponentProps<'input'>, 'onChange'> {
  readonly id: string;
  readonly label: string;
  readonly onValue: (value: string) => void;
  readonly hasProblem: boolean;
}

function Field({ id, label, onValue, hasProblem, ...input }: FieldProps) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-invalid={hasProblem}
        aria-describedby={hasProblem ? PROBLEM_ID : undefined}
        onChange={(event) => {
          onValue(event.target.value);
        }}
        {...input}
      />
    </div>
  );
}
