import { useUiText } from '../interfaceLanguage';
import { PenLine } from 'lucide-react';
import { useState } from 'react';
import type { ProcedureContent } from '../generated/types.gen';
import type { SopFiles } from '../sopFiles';
import { WritingDialog } from './WritingDialog';

export type ProcedureWritingProps = {
  draft: ProcedureContent;
  files?: SopFiles;
  active: number;
  disabled?: boolean;
  apply: (content: ProcedureContent, at: number) => void;
};

export function ProcedureWriting(props: ProcedureWritingProps) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={props.disabled}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <PenLine size={16} aria-hidden /> {t('Writing assistant')}
      </button>
      {open && <WritingDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}
