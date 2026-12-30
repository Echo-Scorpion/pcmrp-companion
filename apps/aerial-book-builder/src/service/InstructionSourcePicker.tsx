import { useUiText } from './interfaceLanguage';
import { UiFailure } from './interfaceLanguage/issue';
import { lazy, Suspense, useState } from 'react';
import { controlledClient } from './controlledClient';
import type { SopDocumentSource, SopSourceStatus } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { useLeanData } from './leanHooks';
import { LeanLoading, LeanPager } from './LeanShared';
import { SourceReference } from './InstructionSources';
import { sourceWarning } from './instructionSourceTools';

const Preview = lazy(() => import('./InstructionSourcePreview'));

type Selection = Pick<SopDocumentSource, 'code' | 'revision'>;

async function list(
  owner: LeanOwner,
  query: { search: string; offset: number },
  signal: AbortSignal,
) {
  if (!owner.supervise || !owner.documents || !owner.valid())
    throw new UiFailure('Check access to Documents.');
  const client = controlledClient('documents', owner.context, owner.lost);
  const page = await client.list({ ...query, view: 'catalog', state: 'current' }, signal);
  if (!owner.valid()) throw new UiFailure('Access changed. Reopen the instruction.');
  return page;
}

function ChoosePage({
  owner,
  choose,
  allowManual,
}: {
  owner: LeanOwner;
  choose: (source: SopDocumentSource) => void;
  allowManual?: boolean;
}) {
  const t = useUiText();
  const [text, type] = useState('');
  const [query, search] = useState({ search: '', offset: 0 });
  const [selection, select] = useState<Selection>();
  const found = useLeanData(owner, list, query, !selection);
  if (selection)
    return (
      <>
        <button type="button" onClick={() => select(undefined)}>
          {t('Choose another document')}
        </button>
        <Suspense fallback={<p role="status">{t('Opening original…')}</p>}>
          <Preview owner={owner} selection={selection} choose={choose} allowManual={allowManual} />
        </Suspense>
      </>
    );
  const current = found.data?.items.filter(
    ({ publication: p }) =>
      p.status === 'current' && !p.withdrawn && p.revision === p.latest_revision,
  );
  function find() {
    search({ search: text.trim(), offset: 0 });
  }
  return (
    <>
      <label>
        {t('Document number or title')}
        <input
          type="search"
          value={text}
          maxLength={120}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              find();
            }
          }}
        />
      </label>
      <div className="lean-actions">
        <button type="button" onClick={find}>
          {t('Find document')}
        </button>
      </div>
      {!found.data ? (
        <LeanLoading {...found} />
      ) : (
        <>
          {!current?.length && <p>{t('No current approvals match this search.')}</p>}
          {current?.map(({ publication: p }) => (
            <button
              type="button"
              key={p.code}
              onClick={() => select({ code: p.code, revision: p.revision })}
            >
              {p.code} {t('· Revision')} {p.revision} ({p.label}) · {p.title}
            </button>
          ))}
          <LeanPager
            size={30}
            offset={query.offset}
            next={found.data.next_offset}
            onPage={(offset) => search({ ...query, offset })}
          />
        </>
      )}
    </>
  );
}

type Props = {
  owner: LeanOwner;
  allowManual?: boolean;
  source?: SopDocumentSource | null;
  status?: SopSourceStatus;
  choose: (source: SopDocumentSource | null) => void;
};

export function InstructionSourcePicker({ owner, source, status, choose, allowManual }: Props) {
  const t = useUiText();
  const [mode, show] = useState<'pick' | 'saved'>();
  if (!owner.supervise || !owner.documents) return null;
  function selected(value: SopDocumentSource | null) {
    show(undefined);
    choose(value);
  }
  const warning = status && sourceWarning(status, t);
  return (
    <div className="lean-stack tight">
      {source && (
        <>
          <SourceReference source={source} />
          {warning && (
            <p className="lean-caution">
              {warning} {t('Choose a current source before approval.')}
            </p>
          )}
        </>
      )}
      <div className="lean-actions">
        {source && (
          <button
            type="button"
            data-draft-field="document"
            onClick={() => show(mode === 'saved' ? undefined : 'saved')}
          >
            {mode === 'saved' ? t('Close original') : t('View saved page')}
          </button>
        )}
        <button type="button" onClick={() => show(mode === 'pick' ? undefined : 'pick')}>
          {mode === 'pick'
            ? t('Cancel selection')
            : source
              ? t('Replace document page')
              : t('Link controlled page')}
        </button>
        {source && (
          <button type="button" onClick={() => selected(null)}>
            {t('Remove reference')}
          </button>
        )}
      </div>
      {mode === 'pick' && (
        <>
          <small>
            {t(
              'Choose a current approval. The original stays in Documents. Write the work instructions separately for readers.',
            )}
          </small>
          <ChoosePage owner={owner} choose={selected} allowManual={allowManual} />
        </>
      )}
      {mode === 'saved' && source && (
        <Suspense fallback={<p role="status">{t('Opening original…')}</p>}>
          <Preview owner={owner} selection={source} pinned />
        </Suspense>
      )}
    </div>
  );
}
