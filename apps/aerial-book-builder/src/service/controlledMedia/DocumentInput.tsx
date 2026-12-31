import {
  lazy,
  Suspense,
  useContext,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react';
import { Files } from 'lucide-react';
import { CompanyNavigation } from '../companyLinks';
import { useUiText } from '../interfaceLanguage';
import { acceptedTypes } from './formats';
import './picker.css';

const Choose = lazy(() => import('./DocumentPicker'));
type Props = Omit<ComponentPropsWithRef<'input'>, 'type'> & {
  label?: ReactNode;
  hint?: ReactNode;
  fieldClass?: string;
  portraitTargets?: { id: string; name: string }[];
};

export function DocumentInput({ ref, label, hint, fieldClass, portraitTargets, ...props }: Props) {
  const t = useUiText();
  const company = useContext(CompanyNavigation);
  const allowed = acceptedTypes(props.accept);
  const [visit, show] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const enabled = company?.enabled.includes('documents') && !!allowed.length;
  const open = visit && enabled && visit === company?.current;
  if (visit && !open) show(undefined);
  const field = (
    <input
      {...props}
      type="file"
      ref={(element) => {
        input.current = element;
        if (typeof ref === 'function') return ref(element);
        if (ref) ref.current = element;
      }}
    />
  );
  const local = label ? (
    <label className={!enabled ? fieldClass : undefined}>
      {label}
      {field}
      {hint}
    </label>
  ) : (
    field
  );
  if (!company || !enabled) return local;
  function deliver(files: File[]) {
    const element = input.current;
    if (
      !element?.isConnected ||
      element.matches(':disabled') ||
      !files.length ||
      (!element.multiple && files.length !== 1)
    )
      return;
    // Run the existing local intake unchanged, including destination-specific
    // validation, permission checks, previews and confirmation prompts.
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    element.files = transfer.files;
    show(undefined);
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const purpose = typeof label === 'string' ? label : props['aria-label'];
  const choose = (
    <button
      type="button"
      className="workspace-button cd-from-documents"
      disabled={props.disabled}
      aria-haspopup="dialog"
      aria-label={purpose ? t('From Documents') + ' · ' + purpose : undefined}
      onClick={() => show(company.current)}
    >
      <Files size={15} aria-hidden="true" />
      {t('From Documents')}
    </button>
  );
  return (
    <>
      {label ? (
        <div className={['cd-file-field', fieldClass].filter(Boolean).join(' ')}>
          {local}
          {choose}
        </div>
      ) : (
        <>
          {local}
          {choose}
        </>
      )}
      {open && (
        <Suspense fallback={<span role="status">{t('Opening Documents…')}</span>}>
          <Choose
            session={company.session}
            multiple={!!props.multiple}
            portraitTargets={portraitTargets}
            allowed={allowed}
            close={() => show(undefined)}
            deliver={deliver}
          />
        </Suspense>
      )}
    </>
  );
}
