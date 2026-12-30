import { RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { useUiText } from '../interfaceLanguage';
import type { LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanPager } from '../LeanShared';
import { RecordRow } from '../ProcedureReview';
import { pageSize, readAuthorFeedback } from './service';

export function AuthorFeedback({
  owner,
  offset,
  onPage,
  back,
  open,
}: {
  owner: LeanOwner;
  offset: number;
  onPage: (offset: number) => void;
  back: () => void;
  open: (id: string, revision: string) => void;
}) {
  const t = useUiText();
  const view = useLeanData(owner, readAuthorFeedback, { offset });
  const pastEnd = offset > 0 && view.data?.entries.length === 0;
  useEffect(() => {
    // Resolving the last correction can remove this page from the live inbox.
    if (pastEnd) onPage(Math.max(0, offset - pageSize));
  }, [pastEnd, offset, onPage]);
  const title = t('Feedback on approved revisions I wrote');
  return (
    <>
      <LeanHeading title={title} back={back}>
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh feedback')}
        </button>
      </LeanHeading>
      <section className="lean-body lean-stack" aria-label={title}>
        {!view.data || pastEnd ? (
          <LeanLoading {...view} />
        ) : (
          <>
            {!view.data.entries.length && (
              <p role="status" className="lean-note">
                {t('No feedback is awaiting review here.')}
              </p>
            )}
            {view.data.entries.map((entry) => (
              <article key={entry.record_id} className="lean-stack tight">
                <h3 dir="auto">
                  {entry.procedure_id} · {entry.procedure_title}
                </h3>
                <RecordRow
                  owner={owner}
                  entry={entry}
                  id={entry.procedure_id}
                  refresh={view.reload}
                  open={(revision) => open(entry.procedure_id, revision)}
                />
              </article>
            ))}
            <LeanPager
              offset={offset}
              size={pageSize}
              next={view.data.next_offset}
              onPage={onPage}
            />
          </>
        )}
      </section>
    </>
  );
}
