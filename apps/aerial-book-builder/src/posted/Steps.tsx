import { useHandheld } from '../handheld/language';
import { Photo } from '../handheld/Photo';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, ShieldAlert } from 'lucide-react';
import type { PublicGuide, ReadPost, SopMedia } from '../service/generated/types.gen';
import { FormattedText } from '../service/procedureFormatting/FormattedText';
import { fetchGuide, noAccess, verifiedFile } from './reader';

type Loader = { visit: ReadPost; guide: PublicGuide; leave: (message: string) => void };
function Caption({ role, alt }: { role?: string | null; alt: string }) {
  const { t } = useHandheld();
  return (
    <figcaption data-role={role}>
      {role === 'good' ? t('Correct') + ' · ' : role === 'bad' ? t('Avoid') + ' · ' : ''}
      {alt}
    </figcaption>
  );
}

function Media({ file, guide, visit, leave }: Loader & { file: SopMedia }) {
  const { t } = useHandheld();
  const [source, show] = useState('');
  const { token, session } = visit;
  const { revision, language } = guide;
  useEffect(() => {
    const request = new AbortController();
    let blob = '';
    async function open() {
      const data = await fetchGuide(
        { token, session, language, revision, view: 'media', sha256: file.sha256 },
        request.signal,
      );
      const bytes = await verifiedFile(data, file.mime, file.size);
      request.signal.throwIfAborted();
      blob = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
      show(blob);
    }
    void open().catch(() => {
      if (!request.signal.aborted) leave(noAccess);
    });
    return () => {
      request.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [token, session, revision, language, file, leave]);
  if (!source) return <p role="status">{t('Checking media…')}</p>;
  return (
    <figure>
      {file.duration_ms ? (
        <video
          controls
          playsInline
          preload="metadata"
          onError={() => leave('This clip cannot be played. Check with your supervisor.')}
          aria-label={file.alt}
          src={source}
        />
      ) : (
        <Photo src={source} caption={file.alt} />
      )}
      <Caption role={file.role} alt={file.alt} />
    </figure>
  );
}

export function Steps(props: Loader) {
  const { t, language } = useHandheld();
  const { guide } = props;
  const [index, select] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const steps = guide.steps ?? [];
  const item = steps[index];
  const media = !!item.photo || !!item.media?.length;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    if (index > 0) heading.current?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  return (
    <section className="pg-work">
      <div className="pg-ruler">
        <strong>
          {t('Step')} {index + 1} {t('of')} {steps.length}
        </strong>
        <progress value={index + 1} max={steps.length} />
      </div>
      <article
        key={index}
        data-media={media}
        data-full-images={guide.full_images === true}
        lang={guide.language ?? undefined}
      >
        <div>
          <h2 tabIndex={-1} ref={heading}>
            {item.title}
          </h2>
          {(item.warning || item.critical) && (
            <div className="pg-warning">
              <ShieldAlert size={22} aria-hidden />
              <div>
                {item.critical && <strong lang={language}>{t('Critical check')}</strong>}
                {item.warning && <p>{item.warning}</p>}
              </div>
            </div>
          )}
          <p className="pg-do">
            <FormattedText text={item.instruction} marks={item.instruction_marks} />
          </p>
          <div className="pg-result">
            <CheckCircle2 size={21} aria-hidden />
            <div>
              <strong lang={language}>{t('Expected result')}</strong>
              <p>
                <FormattedText text={item.expected} marks={item.expected_marks} />
              </p>
            </div>
          </div>
          {item.fields?.map((field) => (
            <div key={field.label} className="pg-field">
              <strong>{field.label}</strong>
              <p>
                <FormattedText text={field.text} marks={field.marks} />
              </p>
            </div>
          ))}
          {item.check && (
            <section className="pg-check" lang={language}>
              <strong>{t('Check in Companion')}</strong>
              <p>
                {item.check.kind === 'measure'
                  ? item.check.minimum +
                    ' ' +
                    t('to') +
                    ' ' +
                    item.check.maximum +
                    ' ' +
                    item.check.unit
                  : item.check.kind === 'choice'
                    ? item.check.options?.join(' / ')
                    : item.check.kind === 'pass'
                      ? t('Pass or fail')
                      : item.check.kind === 'text'
                        ? t('Record a reading')
                        : t('Confirm completion')}
              </p>
              {item.require_photo && <p>{t('Attach a photo of the result.')}</p>}
            </section>
          )}
        </div>
        {media && (
          <div className="pg-media">
            {item.photo && (
              <figure>
                <Photo
                  src={'data:' + item.photo.mime + ';base64,' + item.photo.data}
                  caption={item.photo.alt}
                />
                <Caption role={item.photo_role} alt={item.photo.alt} />
              </figure>
            )}
            {item.media?.map((file, n) => (
              <Media {...props} file={file} key={file.sha256 + n} />
            ))}
          </div>
        )}
      </article>
      <div className="pg-pages">
        <button disabled={!index} onClick={() => select(index - 1)}>
          <ArrowLeft aria-hidden size={17} />
          {t('Previous step')}
        </button>
        {steps.length > 1 && index + 1 === steps.length ? (
          <button onClick={() => select(0)}>{t('Start over')}</button>
        ) : (
          steps.length > 1 && (
            <button className="pg-primary" onClick={() => select(index + 1)}>
              {t('Next step')}
              <ArrowRight aria-hidden size={17} />
            </button>
          )
        )}
      </div>
    </section>
  );
}
