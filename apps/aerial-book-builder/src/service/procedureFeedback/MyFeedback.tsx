import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { SopLink, SopMyFeedbackItem } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { leanDateTime } from '../leanValues';
import { LeanHeading, LeanLoading, LeanPager } from '../LeanShared';
import { languageName } from '../procedureWork';
import { SopColorButton } from '../SopColors';
import { pageSize, readFeedback } from './service';
import './feedback.css';

type Props = { owner: LeanOwner };

export function FeedbackRow({ item }: { item: SopMyFeedbackItem }) {
  const t = useUiText();
  return (
    <article className="lean-panel lean-stack tight sop-feedback-item">
      <div className="lean-line">
        <h4 dir="auto">{item.title}</h4>
        <strong className={item.resolution ? 'lean-good' : 'lean-alert'}>
          {item.resolution ? t('Resolved') : t('Awaiting review')}
        </strong>
      </div>
      <p>
        {item.procedure_id} {t('· Revision')} {item.revision} · {item.station} ·{' '}
        {item.step ? t('Step') + ' ' + item.step : t('Whole procedure')} ·{' '}
        {languageName(item.language)}
        {item.job && ' · ' + t('Job') + ' ' + item.job}
      </p>
      <small>
        {t('Sent')} <time dateTime={item.recorded_at}>{leanDateTime(item.recorded_at)}</time> ·{' '}
        {item.record_id}
      </small>
      <p className="sop-feedback-text" dir="auto">
        {item.note}
      </p>
      {item.resolution && item.resolved_at && (
        <div className="sop-feedback-answer lean-stack tight">
          <div className="lean-line">
            <strong>{t('Supervisor resolution')}</strong>
            <time dateTime={item.resolved_at}>{leanDateTime(item.resolved_at)}</time>
          </div>
          <p className="sop-feedback-text" dir="auto">
            {item.resolution}
          </p>
        </div>
      )}
    </article>
  );
}

function FeedbackHistory({ owner, source }: { owner: LeanOwner; source?: SopLink }) {
  const t = useUiText();
  const [openOnly, filter] = useState(false);
  const [offset, page] = useState(0);
  const view = useLeanData(owner, readFeedback, {
    procedure_id: source?.procedure_id,
    revision: source?.revision,
    offset,
    open_only: openOnly,
  });
  return (
    <section className="lean-stack" aria-label={t('Feedback I submitted')}>
      <div className="lean-line">
        <label className="lean-check">
          <input
            type="checkbox"
            checked={openOnly}
            onChange={(e) => {
              filter(e.target.checked);
              page(0);
            }}
          />
          {t('Awaiting review only')}
        </label>
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh feedback')}
        </button>
      </div>
      {view.data ? (
        <>
          {!view.data.items.length && (
            <p role="status" className="lean-note">
              {offset
                ? t('There are no more results on this page. Choose Previous.')
                : openOnly
                  ? t('No feedback is awaiting review here.')
                  : source
                    ? t('You have no feedback to show on this revision.')
                    : t('You have no feedback to show on the procedures you can read.')}
            </p>
          )}
          {view.data.items.map((item) => (
            <FeedbackRow key={item.record_id} item={item} />
          ))}
          <LeanPager offset={offset} size={pageSize} next={view.data.next_offset} onPage={page} />
        </>
      ) : (
        <LeanLoading {...view} />
      )}
    </section>
  );
}

export function RevisionFeedback({
  owner,
  source,
  submitted,
}: {
  owner: LeanOwner;
  source: SopLink;
  submitted?: string;
}) {
  const t = useUiText();
  const [open, toggle] = useState(!!submitted);
  return (
    <div className="lean-stack">
      <div className="lean-actions">
        <button type="button" aria-expanded={open} onClick={() => toggle(!open)}>
          {t('My feedback on this revision')}
        </button>
      </div>
      {open && <FeedbackHistory owner={owner} source={source} />}
    </div>
  );
}

export function MyFeedback({ owner, back }: Props & { back: () => void }) {
  const t = useUiText();
  return (
    <>
      <LeanHeading title={t('My feedback')} back={back}>
        <SopColorButton />
      </LeanHeading>
      <div className="lean-body lean-stack sop-feedback">
        <p>
          {t(
            'Review your own reports and your supervisor’s answers. Only procedures and jobs you can still access appear here.',
          )}
        </p>
        <FeedbackHistory owner={owner} />
      </div>
    </>
  );
}
