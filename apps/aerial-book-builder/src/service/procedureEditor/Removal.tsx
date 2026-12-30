import { Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ProcedureStep, ProcedureTranslation } from '../generated/types.gen';

type Props = {
  item: ProcedureStep | ProcedureTranslation;
  label: string;
  confirm: string;
  cancel: string;
  disabled?: boolean;
  empty?: boolean;
  remove: () => void;
};

// Confirmation belongs to this rendered item, never an editor-wide flag.
// Keep cancellation under the pointer so a double click cannot delete work.
export function Removal({ item, label, confirm, cancel, disabled, empty, remove }: Props) {
  const [candidate, arm] = useState<Props['item']>();
  const first = useRef<HTMLButtonElement>(null);
  const armed = !disabled && candidate === item;
  function reset() {
    arm(undefined);
    first.current?.focus();
  }
  return (
    <div
      className="lean-actions"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) arm(undefined);
      }}
      onKeyDown={(event) => {
        if (armed && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          reset();
        }
      }}
    >
      <button
        ref={first}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (armed) reset();
          else if (empty) remove();
          else arm(item);
        }}
      >
        {!armed && <Trash2 size={15} aria-hidden />}
        {armed ? cancel : label}
      </button>
      {armed && (
        <button
          type="button"
          onClick={() => {
            arm(undefined);
            remove();
          }}
        >
          <Trash2 size={15} aria-hidden />
          {confirm}
        </button>
      )}
    </div>
  );
}
