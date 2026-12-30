import { useUiText } from './interfaceLanguage';
import { LeanImage } from './LeanShared';
import type { Card } from './kanbanClient';
import { cardDifferences } from './kanbanFields';

export function KanbanCompare({
  before,
  after,
  changesOnly = false,
  versions,
}: {
  before?: Card | null;
  after: Card;
  changesOnly?: boolean;
  versions?: [string, string];
}) {
  const t = useUiText();
  const { previous, next, fields } = cardDifferences(before, after, changesOnly);
  const imageChanged = before?.photo?.data !== after.photo?.data;
  const photo = (before?.photo || after.photo) && (!changesOnly || imageChanged);
  if (!fields.length && !photo) return <small>{t('No visible fields change.')}</small>;
  return (
    <div className="lean-scroll">
      <table className="lean-table kb-compare">
        <thead>
          <tr>
            <th>{t('Field')}</th>
            {before && <th>{versions ? 'V' + versions[0] : t('Current')}</th>}
            <th>{versions ? 'V' + versions[1] : before ? t('Proposed') : t('Card value')}</th>
          </tr>
        </thead>
        <tbody>
          {photo && (
            <tr>
              <th scope="row">{t('Photo')}</th>
              {before && <td>{before.photo ? <LeanImage photo={before.photo} /> : '—'}</td>}
              <td data-changed={imageChanged || undefined}>
                {after.photo ? <LeanImage photo={after.photo} /> : '—'}
              </td>
            </tr>
          )}
          {fields.map((k) => (
            <tr key={k}>
              <th scope="row">{k}</th>
              {previous && <td>{previous[k] || '—'}</td>}
              <td data-changed={(!!previous && previous[k] !== next[k]) || undefined}>
                {next[k] || '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
