import { useState } from 'react';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { useBomOperation, type Authority } from './bomWorkflowShared';

export default function BomNumberCheck({
  authority,
  number,
  disabled,
}: {
  authority: Authority;
  number: string;
  disabled: boolean;
}) {
  const { busy, error, run } = useBomOperation();
  const [message, setMessage] = useState('');
  const part = number.trim().toUpperCase();
  function check() {
    setMessage('');
    void run(
      (signal) => readBomWorkspace(authority, { action: 'copy_numbers', numbers: [part] }, signal),
      (result) =>
        setMessage(
          result.conflicts.length
            ? `${part} is already in use. Enter a different number.`
            : `${part} is available in the current capture. This check does not reserve it. Companion checks again on submission.`,
        ),
    );
  }
  return (
    <div>
      <button type="button" disabled={!part || busy || disabled} onClick={check}>
        {busy ? 'Checking…' : 'Check number'}
      </button>
      <p role="status">
        {message ||
          (!error && 'Enter a number manually. Checking availability does not reserve it.')}
      </p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
