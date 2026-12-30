import { lazy, Suspense, useEffect, useState } from 'react';
import type { SkillCoverage } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanLoading, LeanPager } from '../LeanShared';
import { encoded, type Selection } from './certificate';

const OriginalPreview = lazy(async () => ({
  default: (await import('../ControlledOutput')).OriginalPreview,
}));

export function LocalCertificate({ selected, title }: { selected: Selection; title: string }) {
  const t = useUiText();
  const [data, show] = useState<string>();
  useEffect(() => {
    let open = true;
    void selected.original
      .arrayBuffer()
      .then((value) => {
        if (open) show(encoded(new Uint8Array(value)));
      })
      .catch(() => {
        if (open) show('');
      });
    return () => {
      open = false;
    };
  }, [selected]);
  if (data === '') return <p role="alert">{t('Invalid PDF')}</p>;
  const loading = <p role="status">{t('Loading…')}</p>;
  return data ? (
    <Suspense fallback={loading}>
      <OriginalPreview type="application/pdf" encoded={data} title={title} />
    </Suspense>
  ) : (
    loading
  );
}

export function CertificatePicker({
  owner,
  select,
  disabled,
}: {
  owner: LeanOwner;
  select: (row: SkillCoverage) => void;
  disabled: boolean;
}) {
  const t = useUiText();
  const [input, change] = useState('');
  const [query, find] = useState({ search: '', offset: 0 });
  useEffect(() => {
    if (query.search === input) return;
    const wait = window.setTimeout(() => find({ offset: 0, search: input }), 180);
    return () => window.clearTimeout(wait);
  }, [input, query.search]);
  const { data, reload, error } = useLeanData(
    owner,
    lean.skills,
    { ...query, archived: false },
    input === query.search,
  );
  return (
    <section className="lean-panel lean-stack tight" aria-label={t('Choose a training record')}>
      <label>
        {t('Employee, skill or SOP')}
        <input
          type="search"
          maxLength={96}
          value={input}
          onChange={(event) => change(event.target.value)}
        />
      </label>
      {!data ? (
        <LeanLoading error={error} reload={reload} />
      ) : (
        <>
          <div className="certificate-options">
            {!data.items.length && <p role="status">{t('No match')}</p>}
            {data.items.map((row) => {
              const { employee_id, employee, skill_id, skill } = row.target;
              const blocked =
                row.target.archived ||
                row.gaps.some((gap) => ['archived', 'unavailable', 'name_conflict'].includes(gap));
              return (
                <button
                  key={employee_id + '/' + skill_id}
                  type="button"
                  disabled={disabled || blocked || row.level === null || !row.assessed_on}
                  onClick={() => select(row)}
                >
                  <span>
                    <strong>{employee}</strong> · {employee_id}
                  </span>
                  <span>
                    {skill} · {skill_id}
                  </span>
                  <span>
                    {blocked ? t('Unavailable') : (row.assessed_on ?? t('No assessment recorded'))}
                  </span>
                </button>
              );
            })}
          </div>
          <LeanPager
            next={data.next_offset}
            offset={query.offset}
            size={100}
            onPage={(offset) => find({ ...query, offset })}
          />
        </>
      )}
    </section>
  );
}
