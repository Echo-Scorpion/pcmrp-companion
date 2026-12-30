import { useHandheld } from '../handheld/language';
import { Photo } from '../handheld/Photo';
import { useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2 } from 'lucide-react';
import type { StationInstructions, SkillsItem, SopMedia } from '../service/generated/types.gen';
import { StationProblem, type Keys, type TrainingConnection } from './requests';

export type DeskAccess = {
  station: TrainingConnection;
  keys: Keys;
  leave: (message: string) => void;
};
type Props = DeskAccess & { item: SkillsItem };

function Illustration({
  station,
  keys,
  item,
  file,
  caption,
  leave,
}: Props & { file: SopMedia; caption: string }) {
  const { t } = useHandheld();
  const [source, set] = useState('');
  const [failed, error] = useState(false);
  const [request, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void station.media({ ...keys, skill_id: item.skill_id, sha256: file.sha256 }, signal).then(
      (response) => {
        if (signal.aborted) return;
        if (response.mime !== file.mime || atob(response.data).length !== file.size) {
          leave('The media in this lesson changed. Ask your trainer to check it.');
          return;
        }
        set('data:' + file.mime + ';base64,' + response.data);
      },
      (reason) => {
        if (signal.aborted) return;
        if (reason instanceof StationProblem && reason.locked) leave(reason.message);
        else error(true);
      },
    );
    return () => controller.abort();
  }, [station, keys, item, file, leave, request]);
  if (failed)
    return (
      <p className="alert" role="alert">
        {t('The illustration could not be shown.')}{' '}
        <button
          type="button"
          onClick={() => {
            set('');
            error(false);
            retry((v) => v + 1);
          }}
        >
          {t('Try again')}
        </button>
      </p>
    );
  if (!source)
    return (
      <div role="status" className="helper">
        {t('Loading')} {caption}…
      </div>
    );
  return (
    <figure>
      {file.mime.startsWith('video/') ? (
        <video
          controls
          playsInline
          preload="metadata"
          onError={() => error(true)}
          aria-label={caption}
          src={source}
        />
      ) : (
        <Photo caption={caption} retry={() => error(true)} src={source} />
      )}
      <figcaption>
        {file.role === 'good'
          ? t('Correct') + ' · '
          : file.role === 'bad'
            ? t('Avoid') + ' · '
            : ''}
        {caption}
      </figcaption>
    </figure>
  );
}

export function Reading(props: Props & { complete: boolean; ack: (done: boolean) => void }) {
  const { t, notice: localNotice, language: controls } = useHandheld();
  const { station, keys, item, leave, complete, ack } = props;
  const [page, open] = useState<StationInstructions>();
  const [failure, warn] = useState('');
  const [version, refresh] = useState(0);
  const [language, pick] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void station.page({ ...keys, skill_id: item.skill_id }, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        if (!result.content?.steps?.length || result.content.procedure_id !== item.procedure_id) {
          leave('This instruction could not be verified. Ask your trainer to check it.');
          return;
        }
        open(result);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof StationProblem && reason.locked) leave(reason.message);
        else warn('The instruction could not be opened. Check the connection.');
      },
    );
    return () => controller.abort();
  }, [station, keys, item, leave, version]);
  if (failure)
    return (
      <section role="alert" className="alert">
        {localNotice(failure)}
        <button
          type="button"
          onClick={() => {
            warn('');
            refresh((n) => n + 1);
          }}
        >
          {t('Try again')}
        </button>
      </section>
    );
  if (!page) return <p role="status">{t('Opening the approved instruction…')}</p>;
  const document = page.content;
  const local = document.translations?.find((t) => t.language === language);
  return (
    <section className="reading" data-full-images={page.full_images === true}>
      <div className="row">
        <span className="eyebrow">
          <BookOpen />
          {t('Approved instruction · Rev')} {item.procedure_revision}
        </span>
        {!!document.translations?.length && (
          <label>
            {t('Read in')}
            <select
              value={language}
              onChange={(e) => {
                pick(e.target.value);
                ack(false);
              }}
            >
              <option value="">{document.language.toUpperCase()}</option>
              {document.translations.map((t) => (
                <option key={t.language} value={t.language}>
                  {t.language.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {page.link_change_warning && (
        <p className="alert" role="alert">
          {t('A linked instruction changed. Check the assigned revision with your trainer.')}
        </p>
      )}
      <div lang={local?.language ?? document.language}>
        <h3>{local?.title ?? document.title}</h3>
        {document.steps.map((step, index) => {
          const text = local?.steps[index] ?? step;
          const captions = local?.steps[index]?.captions;
          const photoCaption = captions?.[0] ?? step.photo?.alt;
          return (
            <section key={index} className="step">
              <h4>
                {index + 1}. {text.title}
              </h4>
              {text.warning && (
                <p className="alert">
                  <AlertTriangle />
                  {text.warning}
                </p>
              )}
              <p className="copy">{text.instruction}</p>
              {step.photo && (
                <figure>
                  <Photo
                    caption={photoCaption ?? step.photo.alt}
                    src={'data:' + step.photo.mime + ';base64,' + step.photo.data}
                  />
                  <figcaption>
                    {step.photo_role === 'bad'
                      ? t('Avoid') + ' · '
                      : step.photo_role === 'good'
                        ? t('Correct') + ' · '
                        : ''}
                    {photoCaption}
                  </figcaption>
                </figure>
              )}
              {step.media?.map((f, n) => (
                <Illustration
                  {...props}
                  key={f.sha256 + n}
                  file={f}
                  caption={captions?.[n + Number(!!step.photo)] ?? f.alt}
                />
              ))}
              <p className="copy expected">
                <CheckCircle2 /> {text.expected}
              </p>
              {step.link && (
                <p className="helper" lang={controls}>
                  {t('Also review')} {step.link.procedure_id} {t('revision')} {step.link.revision}{' '}
                  {t('with your trainer.')}
                </p>
              )}
            </section>
          );
        })}
      </div>
      <label className="check">
        <input
          type="checkbox"
          required
          checked={complete}
          onChange={(e) => ack(e.currentTarget.checked)}
        />
        {t('I read the instructions and checked the examples.')}
      </label>
    </section>
  );
}
