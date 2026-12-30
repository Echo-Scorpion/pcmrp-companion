import type { LeanReceipt } from './generated/types.gen';
import { useUiText } from './interfaceLanguage';

export function KanbanBatchReceipt({ receipt }: { receipt: LeanReceipt }) {
  const t = useUiText();
  if (!receipt.card_results?.length) return null;
  const pending = receipt.outcome === 'kanban_submitted';
  return (
    <section className="lean-stack tight">
      {pending && <p>{t('The current labels stay in use until the changes are approved.')}</p>}
      <div className="lean-scroll">
        <table className="lean-table">
          <caption>{t('Batch results')}</caption>
          <thead>
            <tr>
              <th>{t('Card')}</th>
              <th>{t('Reviewed version')}</th>
              <th>{pending ? t('Review submission') : t('Published version')}</th>
            </tr>
          </thead>
          <tbody>
            {receipt.card_results.map(({ key, previous, submission, version }) => (
              <tr key={key}>
                <th scope="row">{key}</th>
                <td>{previous}</td>
                <td>{pending ? submission : version}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
