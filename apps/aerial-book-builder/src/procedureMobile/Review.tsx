import { useState } from 'react';
import { Save } from 'lucide-react';
import type { SopReviewers } from '../service/generated/types.gen';
import { useUiText } from '../service/interfaceLanguage';
import { routingProblem } from '../service/procedureAccess/approval';
import { readerLabels } from '../service/procedureAccess/rules';
import { Preview } from './Step';
import { useWords } from './labels';
import type { Work } from './draft';
import { PriorStep } from './PairedStep';

type Props = Work & {
  view: SopReviewers;
  edit: (step?: number) => void;
  save: (approvers: string[]) => void;
  assignedReviewers?: string[];
};

export function Review({ view, content, files, edit, save, assignedReviewers }: Props) {
  const t = useWords(),
    ui = useUiText();
  const { route, people, context } = view;
  const count = content.signoffs ?? 1;
  const names = readerLabels(people);
  function name(id: string) {
    return names.get(id) ?? t('unavailable');
  }
  const pooled = !!route?.pools?.length;
  const [assigned, choose] = useState(() =>
    Array.from({ length: count }, (_, i) =>
      assignedReviewers ? (assignedReviewers[i] ?? '') : pooled ? '' : (route?.required[i] ?? ''),
    ),
  );
  const [confirmed, confirm] = useState(false);
  const picks = assigned.filter(Boolean);
  const issue =
    routingProblem(route, picks, context.actor_sid, [], false, ui) ||
    ((picks.length > 0 && picks.length !== count) ||
    new Set(picks).size !== picks.length ||
    picks.some((id) => !names.has(id)) ||
    (!picks.length && !pooled && route?.hold_unassigned)
      ? t('review')
      : '');
  return (
    <>
      <h1>{t('preview')}</h1>
      <section className="mobile-panel">
        <strong>
          {content.procedure_id} · {content.title}
        </strong>
        <span>
          {content.station} · {content.language}
        </span>
        {content.folder && <span>{content.folder}</span>}
        {!!content.tags?.length && <span>{content.tags.join(', ')}</span>}
        <p>
          {t('reason')} · {content.revision_note}
        </p>
        <button type="button" onClick={() => edit()}>
          {t('details')}
        </button>
      </section>
      {content.steps.map((step, n) => (
        <section key={n} className="mobile-panel">
          <h2>
            {n + 1} · {step.title}
          </h2>
          {step.warning && (
            <strong className="mobile-warning">
              {t('warning')} · {step.warning}
            </strong>
          )}
          <p>{step.instruction}</p>
          <p>
            {t('expected')} · {step.expected}
          </p>
          {assignedReviewers && <PriorStep step={step} />}
          {step.check?.kind === 'pass' && (
            <strong>
              {t('pass')}
              {step.critical ? ' · ' + t('critical') : ''}
            </strong>
          )}
          {step.media?.map((item, i) => (
            <div className="mobile-file" key={item.sha256 + i}>
              <Preview media={item} file={files[item.sha256]} />
              <span>
                {t(item.role)} · {item.alt}
              </span>
              {content.thumbnail_sha256 === item.sha256 && <small>{t('thumbnail')}</small>}
            </div>
          ))}
          <button type="button" onClick={() => edit(n)}>
            {t('edit')} · {t('step')} {n + 1}
          </button>
        </section>
      ))}
      <section className="mobile-panel">
        <h2>
          {t('route')} · {count}
        </h2>
        {!!route?.rules.length && <p>{route.rules.join(', ')}</p>}
        {route?.independent && <p>{t('independent')}</p>}
        {!!route?.required.length && (
          <p>
            {t('required')} · {route.required.map(name).join(', ')}
          </p>
        )}
        {route?.pools?.map((pool) => (
          <p key={pool.name}>
            {pool.name} · {pool.members.map(name).join(', ')}
          </p>
        ))}
        {assigned.map((current, n) => (
          <label key={n}>
            {t('reviewer')} {n + 1}
            <select
              value={current}
              disabled={!!assignedReviewers}
              onChange={(e) => {
                choose(assigned.map((id, i) => (n === i ? e.target.value : id)));
                confirm(false);
              }}
            >
              <option value="">{t(pooled ? 'pool' : 'unassigned')}</option>
              {people
                .filter((person) => !route?.independent || person.sid !== context.actor_sid)
                .map((person) => (
                  <option key={person.sid} value={person.sid}>
                    {name(person.sid)}
                  </option>
                ))}
            </select>
          </label>
        ))}
        {issue && <p role="alert">{issue}</p>}
        <p>{t(assignedReviewers ? 'checkEdit' : 'check')}</p>
        <label className="mobile-check">
          <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
          {t('consent')}
        </label>
        <button
          type="button"
          className="primary"
          disabled={!confirmed || !!issue}
          onClick={() => save(picks)}
        >
          <Save />
          {t('save')}
        </button>
      </section>
    </>
  );
}
