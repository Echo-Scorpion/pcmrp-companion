import type { Card } from '../service/kanbanClient';
import { cardDifferences } from '../service/kanbanFields';
import type { PhoneView } from './requests';
import { useWords } from './labels';

const enums = new Set(['Method', 'Template', 'Status', 'Band color', 'Pull QR']);
export function Review({ view, card, note }: { view: PhoneView; card: Card; note: string }) {
  const { t, choice } = useWords();
  const { previous, next, fields } = cardDifferences(view.card, card, false);
  const show = (key: string, value?: string | null) =>
    value && enums.has(key) ? choice(value) : value || '—';
  return (
    <section>
      <h2>{t('Review card')}</h2>
      <p className="kp-caution">
        {view.approval_required
          ? t('A different supervisor must approve this card before printing.')
          : t('This saves a released version. Print and replace the labels at the workstation.')}
      </p>
      <strong>{t('Change note')}</strong>
      <p>{note}</p>
      {(view.card?.photo || card.photo) && (
        <div className="kp-pair">
          {view.card?.photo && (
            <figure>
              <figcaption>{t('Current')}</figcaption>
              <img
                src={'data:' + view.card.photo.mime + ';base64,' + view.card.photo.data}
                alt={view.card.photo.alt}
              />
            </figure>
          )}
          {card.photo ? (
            <figure>
              <figcaption>{t('Proposed')}</figcaption>
              <img
                src={'data:' + card.photo.mime + ';base64,' + card.photo.data}
                alt={card.photo.alt}
              />
            </figure>
          ) : (
            <small>{t('The photo is removed.')}</small>
          )}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th>{t('Field')}</th>
            {previous && <th>{t('Current')}</th>}
            <th>{t('Proposed')}</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((key) => (
            <tr key={key}>
              <th scope="row">{choice(key)}</th>
              {previous && <td>{show(key, previous[key])}</td>}
              <td data-change={!!previous && previous[key] !== next[key]}>
                {show(key, next[key])}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
