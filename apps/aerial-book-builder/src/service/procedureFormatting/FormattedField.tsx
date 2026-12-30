import { useUiText } from '../interfaceLanguage';
import { useId, useRef, useState, type TextareaHTMLAttributes } from 'react';
import { List, ListOrdered, RemoveFormatting } from 'lucide-react';
import type { SopTextMark } from '../generated/types.gen';
import { addList, editMarks, toggleMark, validMarks } from './format';
import { FormattedText } from './FormattedText';
import './format.css';

type Props = Pick<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'id' | 'lang' | 'placeholder' | 'rows' | 'aria-describedby' | 'onFocus' | 'onKeyDown'
> & {
  label: string;
  value: string;
  marks?: SopTextMark[];
  change: (text: string, marks: SopTextMark[]) => void;
};

type Action = 'bold' | 'italic' | 'bullet' | 'number' | 'clear';

export function FormattedField({
  label,
  value,
  marks = [],
  change,
  id,
  onKeyDown,
  ...input
}: Props) {
  const t = useUiText();
  const unique = useId();
  const field = id ?? unique;
  const area = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const stale = !validMarks(value, marks);
  const expanded = open || stale;

  function apply(action: Action) {
    const element = area.current;
    if (!element) return;
    const { selectionStart: start, selectionEnd: end } = element;
    setOpen(true);
    setNotice('');
    try {
      if (action === 'bullet' || action === 'number') {
        const list = addList(value, marks, start, end, action);
        change(list.value, list.marks);
        requestAnimationFrame(() => {
          if (element.isConnected && element.value === list.value)
            element.setSelectionRange(list.start, list.end);
        });
      } else {
        change(value, toggleMark(value, marks, start, end, action));
      }
    } catch (error) {
      setNotice((error as Error).message);
    }
    element.focus({ preventScroll: true });
  }

  return (
    <div className="sop-text-field">
      <label id={field + '-label'} htmlFor={field}>
        {label}
      </label>
      <button
        type="button"
        className="lean-link"
        aria-expanded={expanded}
        aria-describedby={field + '-label'}
        aria-controls={expanded ? field + '-tools' : undefined}
        onClick={() => {
          setOpen(!expanded);
          setNotice('');
        }}
      >
        {t('Format')}
        {marks.length > 0 && <span> · {marks.length}</span>}
      </button>
      <textarea
        {...input}
        id={field}
        ref={area}
        dir="auto"
        required
        maxLength={1200}
        value={value}
        onChange={(event) => {
          const next = event.currentTarget.value;
          const updated = editMarks(value, next, marks, event.currentTarget.selectionStart);
          const removed = updated.length < marks.length && !!next;
          if (removed) setOpen(true);
          setNotice(
            removed ? t('Emphasis cleared on edited text. Select it again to reapply.') : '',
          );
          change(next, updated);
        }}
        onKeyDown={(event) => {
          if (
            !event.nativeEvent.isComposing &&
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey
          ) {
            const key = event.key.toLowerCase();
            if (key === 'b' || key === 'i') {
              event.preventDefault();
              apply(key === 'b' ? 'bold' : 'italic');
              return;
            }
          }
          onKeyDown?.(event);
        }}
      />
      {expanded && (
        <div className="sop-text-tools" id={field + '-tools'}>
          <div className="lean-actions">
            <button
              type="button"
              title={t('Bold (Ctrl+B)')}
              aria-keyshortcuts="Control+B"
              onClick={() => apply('bold')}
            >
              <strong>{t('Bold')}</strong>
            </button>
            <button
              type="button"
              title={t('Italic (Ctrl+I)')}
              aria-keyshortcuts="Control+I"
              onClick={() => apply('italic')}
            >
              <em>{t('Italic')}</em>
            </button>
            <button type="button" onClick={() => apply('bullet')}>
              <List size={15} aria-hidden />
              {t('Bullets')}
            </button>
            <button type="button" onClick={() => apply('number')}>
              <ListOrdered size={15} aria-hidden />
              {t('Number')}
            </button>
            <button type="button" disabled={!marks.length && !stale} onClick={() => apply('clear')}>
              <RemoveFormatting size={15} aria-hidden />
              {t('Clear')}
            </button>
          </div>
          <small role="status" className={stale || notice ? 'lean-alert' : undefined}>
            {stale
              ? t('The wording changed. Clear outdated formatting.')
              : notice ||
                t(
                  'Select words for Ctrl+B or Ctrl+I. Lists add text to each selected line. Clear removes emphasis.',
                )}
          </small>
          {value && (
            <div className="sop-text-preview">
              <small>{t('Preview')}</small>
              <div dir="auto" lang={input.lang}>
                <FormattedText text={value} marks={marks} />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
