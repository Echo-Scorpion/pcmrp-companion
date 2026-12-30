import { useUiText } from '../interfaceLanguage';
import type { resumeGroup } from './groupProgress';

type Props = {
  progress: NonNullable<ReturnType<typeof resumeGroup>>;
  resume: () => void;
  finish: () => void;
};

export default function GroupResume({ progress, resume, finish }: Props) {
  const t = useUiText();
  const { confirmed, remaining, unavailable } = progress;
  return (
    <section className="lean-body lean-stack">
      {remaining.length > 0 && (
        <p>{t('Review the remaining changes before submitting more drafts.')}</p>
      )}
      {unavailable && (
        <p className="lean-alert" role="alert">
          {t(
            'One or more approved revisions changed or are unavailable. Check the current library before starting another group.',
          )}
        </p>
      )}
      <div className="lean-actions">
        {remaining.length > 0 && (
          <button type="button" className="lean-primary" onClick={resume}>
            {t('Review remaining procedures')} ({remaining.length})
          </button>
        )}
        <button type="button" onClick={finish}>
          {remaining.length || unavailable ? t('Discard remaining changes') : t('Done')}
        </button>
        <small>{t('This keeps any drafts already submitted.')}</small>
      </div>
      {confirmed.length > 0 && (
        <div className="lean-scroll">
          <table className="lean-table">
            <caption>{t('Previous results')}</caption>
            <thead>
              <tr>
                <th>{t('Procedure')}</th>
                {progress.group.mode === 'copy' && <th>{t('New procedure ID')}</th>}
                <th>{t('Draft revision')}</th>
              </tr>
            </thead>
            <tbody>
              {confirmed.map(({ id, target, revision }) => (
                <tr key={id}>
                  <th scope="row">{id}</th>
                  {progress.group.mode === 'copy' && <td>{target}</td>}
                  <td>{revision}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
