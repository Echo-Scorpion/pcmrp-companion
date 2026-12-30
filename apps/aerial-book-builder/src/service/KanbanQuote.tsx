import { issueText } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useContext, useState } from 'react';
import { FileText } from 'lucide-react';
import { CompanyNavigation } from './companyLinks';
import type { ReleasedCard } from './kanbanClient';
import {
  canQuoteRefill,
  checkKanbanQuote,
  quoteWarning,
  quoteNoticeText,
  type QuoteNotice,
} from './kanbanQuoteCheck';
import type { LeanOwner } from './leanClient';
import type { useLeanTask } from './leanHooks';
import { SessionWorkContext, useWorkMarkers } from './sessionWork';
import { SupplierQuoteNavigation } from './supplierQuoteSeed';

type Props = {
  owner: LeanOwner;
  row: ReleasedCard;
  blocked: boolean;
  task: ReturnType<typeof useLeanTask>;
  amount: string;
  placementDraft: string;
};

type Review = { key: string; warnings: QuoteNotice[]; changed: boolean };

export function KanbanQuote({ owner, row, blocked, task, amount, placementDraft }: Props) {
  const t = useUiText();
  const open = useContext(SupplierQuoteNavigation);
  const navigation = useContext(CompanyNavigation);
  const work = useContext(SessionWorkContext);
  const markers = useWorkMarkers();
  const [review, setReview] = useState<Review>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  if (!open || navigation?.current !== 'kanban' || !canQuoteRefill(owner, navigation.session, row))
    return null;
  const pending = markers.some((item) => item.area === 'quotes' && item.state === 'pending');
  function prepare() {
    if (!open || !navigation || pending || blocked || checking) return;
    setChecking(true);
    setReview(undefined);
    setError('');
    void task
      .run(
        async (signal) => {
          try {
            const checked = await checkKanbanQuote(owner, navigation.session, row, signal);
            const edits = work?.snapshot().filter((item) => item.area === 'quotes') ?? [];
            if (edits.some((item) => item.state === 'pending'))
              throw new Error(t('Verify the pending quote save before starting another request.'));
            const draft = edits.some((item) => item.state === 'draft');
            const warnings = [...checked.notices, ...quoteWarning(draft, !!placementDraft)];
            const key = JSON.stringify([checked.key, draft, placementDraft]);
            return { seed: checked.seed, key, warnings };
          } catch (reason) {
            if (!signal.aborted)
              setError(
                reason instanceof Error
                  ? issueText(reason, t)
                  : t('Check your connection and try again.'),
              );
            return null;
          }
        },
        (checked) => {
          if (!checked) return;
          if (review?.key !== checked.key && (checked.warnings.length || review)) {
            setReview({ key: checked.key, warnings: checked.warnings, changed: !!review });
          } else open(checked.seed);
        },
      )
      .finally(() => setChecking(false));
  }
  const action = review ? t('Open quote draft') : t('Prepare supplier quote');
  return (
    <div className="lean-stack tight">
      {review && (
        <div className="lean-caution" role="status">
          <b>
            {review.changed
              ? t('Details changed. Review again.')
              : t('Check before requesting prices')}
          </b>
          {review.warnings.map((warning, index) => (
            <p key={index}>{quoteNoticeText(warning, t)}</p>
          ))}
          {!!review.warnings.length && (
            <small>
              {t('Check any incoming stock. Adjust the draft if you need fewer than')} {amount}.
            </small>
          )}
        </div>
      )}
      <button
        type="button"
        aria-label={action}
        disabled={blocked || pending || checking}
        onClick={prepare}
      >
        <FileText size={16} />
        {action}
      </button>
      {review && (
        <button type="button" onClick={() => setReview(undefined)}>
          {t('Stay on this refill')}
        </button>
      )}
      {checking ? (
        <small role="status">{t('Checking the refill and open orders…')}</small>
      ) : pending ? (
        <small>{t('Finish the pending save in Supplier Quotes first.')}</small>
      ) : (
        <small>
          {t('Start with')} {amount}{' '}
          {t('still needed. Choose suppliers in the draft. Nothing is sent or ordered.')}
        </small>
      )}
      {error && (
        <p role="alert" className="lean-caution">
          {error}
        </p>
      )}
    </div>
  );
}
