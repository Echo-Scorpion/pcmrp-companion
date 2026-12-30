import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Send } from 'lucide-react';
import { LocalPreview } from '../service/procedureMediaStudio/LocalPreview';
import { appendDictation } from '../service/procedureMediaStudio/localSpeech';
import { CaptureTools } from './CaptureTools';
import type { SopPhoneView } from '../service/generated/types.gen';
import type { SopAttachment } from '../service/procedureMediaStudio/attachments';
import { blankTake, prepareTransfer, validateTakes, type Take, type Transfer } from './transfer';
import { useLabel, type Label } from './labels';

function move<T>(list: T[], from: number, to: number) {
  const copy = list.slice();
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}
function Order({ at, count, change }: { at: number; count: number; change: (to: number) => void }) {
  const t = useLabel();
  if (count < 2) return null;
  return (
    <>
      <button type="button" disabled={!at} onClick={() => change(at - 1)}>
        <ArrowUp aria-hidden />
        {t('prev')}
      </button>
      <button type="button" disabled={at === count - 1} onClick={() => change(at + 1)}>
        <ArrowDown aria-hidden />
        {t('next')}
      </button>
    </>
  );
}
function Gallery({
  files,
  change,
}: {
  files: SopAttachment[];
  change?: (next: SopAttachment[]) => void;
}) {
  const t = useLabel();
  return files.map(({ media, file }, index) => {
    const caption = t(media.duration_ms ? 'clip' : 'photo') + ' ' + (index + 1);
    const update = (values: Partial<typeof media>) =>
      change?.(
        files.map((item, i) => (index === i ? { file, media: { ...media, ...values } } : item)),
      );
    return (
      <figure key={index}>
        <LocalPreview file={file} alt={media.alt || caption} />
        <figcaption>
          <strong>
            {caption}
            {media.duration_ms ? ' · ' + (media.duration_ms / 1000).toFixed(1) + ' s' : ''}
          </strong>
          {!change ? (
            <p>
              {media.alt} · {t(media.role)}
            </p>
          ) : (
            <>
              <label>
                {t('description')} {index + 1}
                <input
                  maxLength={96}
                  required
                  placeholder={t('descriptionHint')}
                  value={media.alt}
                  onChange={(e) => update({ alt: e.target.value })}
                />
              </label>
              {!media.duration_ms && (
                <label>
                  {t('role')}
                  <select
                    value={media.role}
                    onChange={(e) => update({ role: e.target.value as typeof media.role })}
                  >
                    {(['show', 'good', 'bad'] as const).map((role) => (
                      <option key={role} value={role}>
                        {t(role)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="line">
                <Order
                  at={index}
                  count={files.length}
                  change={(to) => change(move(files, index, to))}
                />
                <button
                  type="button"
                  className="muted"
                  onClick={() => change(files.filter((_, i) => i !== index))}
                >
                  {t('remove')}
                </button>
              </div>
            </>
          )}
        </figcaption>
      </figure>
    );
  });
}

export function Author({
  view,
  start,
  close,
}: {
  view: SopPhoneView;
  start: (plan: Transfer) => void;
  close: () => void;
}) {
  const t = useLabel();
  const [rows, setRows] = useState<Take[]>(() => [blankTake()]);
  const [at, select] = useState(0);
  const [problem, warn] = useState<Label | null>(null);
  const [review, show] = useState(false);
  const [ask, confirm] = useState<'clear' | 'remove' | null>(null);
  const row = rows[at];
  const files = rows.flatMap((take) => take.files);
  const bytes = files.reduce((sum, item) => sum + item.file.size, 0);
  const spaces = Math.min((view.step ? view.spaces : 6) - row.files.length, 40 - files.length);
  const step = (i: number) => (view.step ? t('step') : t('new')) + ' ' + (view.step ?? i + 1);
  function go(index: number, review = false) {
    select(index);
    warn(null);
    confirm(null);
    show(review);
    window.scrollTo(0, 0);
  }
  function change(next: Partial<Take>) {
    setRows(rows.map((item, index) => (at === index ? { ...item, ...next } : item)));
    warn(null);
  }
  function inspect() {
    const issue = validateTakes(view, rows);
    if (issue) {
      const first = rows.findIndex((item) => !!validateTakes(view, [item]));
      if (first >= 0) select(first);
      warn(issue);
      return;
    }
    go(at, true);
  }
  function send() {
    try {
      start(prepareTransfer(view, rows));
    } catch {
      warn('limit');
    }
  }
  return (
    <>
      {!review && (
        <>
          <div className="line">
            <h1>{step(at)}</h1>
            <small>
              {t('instructionLanguage')} · {view.language}
            </small>
          </div>
          {rows.length > 1 && (
            <>
              <nav aria-label={t('step')}>
                {rows.map((item, i) => (
                  <button
                    key={i}
                    type="button"
                    aria-pressed={at === i}
                    title={item.title}
                    onClick={() => go(i)}
                  >
                    {i + 1}
                  </button>
                ))}
              </nav>
              <div className="line">
                <Order
                  at={at}
                  count={rows.length}
                  change={(to) => {
                    setRows(move(rows, at, to));
                    go(to);
                  }}
                />
                <button type="button" className="muted" onClick={() => confirm('remove')}>
                  {t('removeStep')}
                </button>
              </div>
            </>
          )}
          {ask === 'remove' && (
            <section role="alert">
              <p>{t('removeAsk')}</p>
              <div className="line">
                <button type="button" onClick={() => confirm(null)}>
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRows(rows.filter((_, i) => i !== at));
                    go(Math.max(0, at - 1));
                  }}
                >
                  {t('remove')}
                </button>
              </div>
            </section>
          )}
          <section className="entry">
            {!view.step && (
              <label>
                {t('titleLabel')}
                <input
                  maxLength={96}
                  required
                  value={row.title}
                  onChange={(e) => change({ title: e.target.value })}
                />
              </label>
            )}
            <div>
              <label htmlFor="instruction-text">{t('wordsLabel')}</label>
              <textarea
                id="instruction-text"
                disabled={!view.word_space}
                value={row.words}
                rows={3}
                lang={view.language}
                maxLength={view.word_space}
                placeholder={t('hint')}
                onChange={(e) => change({ words: e.target.value })}
              />
              <small>
                {view.word_space - row.words.length} {t('characters')}
              </small>
            </div>
            <CaptureTools
              key={at}
              language={view.language}
              canDictate={row.words.length < view.word_space}
              spaces={bytes === view.max_bytes ? 0 : spaces}
              warn={warn}
              onWords={(text) => {
                try {
                  const words = appendDictation(row.words, text);
                  if (words.length > view.word_space) return warn('words');
                  change({ words });
                } catch {
                  warn('words');
                }
              }}
              onFiles={(added) => {
                if (bytes + added.reduce((sum, item) => sum + item.file.size, 0) > view.max_bytes)
                  return warn('limit');
                change({ files: [...row.files, ...added] });
              }}
            />
            <small>
              {t('space')} · {spaces} · {(bytes / 1048576).toFixed(1)} /{' '}
              {(view.max_bytes / 1048576).toFixed(1)} {t('used')}
            </small>
          </section>
          <Gallery files={row.files} change={(files) => change({ files })} />
          {!view.step && rows.length < view.spaces && (
            <button
              type="button"
              className="wide"
              onClick={() => {
                setRows([...rows, blankTake()]);
                go(rows.length);
              }}
            >
              <Plus aria-hidden />
              {t('add')}
            </button>
          )}
        </>
      )}
      {review && (
        <>
          <h1>{t('reviewHeading')}</h1>
          <p>{t('purpose')}</p>
          {rows.map((item, index) => (
            <section className="entry" key={index}>
              <div className="line">
                <h2>
                  {step(index)}
                  {item.title.trim() ? ' · ' + item.title.trim() : ''}
                </h2>
                <button type="button" onClick={() => go(index)}>
                  {t('edit')}
                </button>
              </div>
              {item.words.trim() && <p className="literal">{item.words.trim()}</p>}
              <Gallery files={item.files} />
            </section>
          ))}
        </>
      )}
      <p className="fine">{t('privacy')}</p>
      <div className="action">
        {problem && <p role="alert">{t(problem)}</p>}
        <button type="button" className="primary wide" onClick={review ? send : inspect}>
          {review && <Send aria-hidden />}
          {t(review ? 'send' : 'review')}
        </button>
      </div>
      {ask === 'clear' ? (
        <section role="alert">
          <p>{t('confirm')}</p>
          <div className="line">
            <button type="button" onClick={() => confirm(null)}>
              {t('leave')}
            </button>
            <button type="button" onClick={close}>
              {t('clear')}
            </button>
          </div>
        </section>
      ) : (
        <button type="button" className="muted wide" onClick={() => confirm('clear')}>
          {t('clear')}
        </button>
      )}
    </>
  );
}
