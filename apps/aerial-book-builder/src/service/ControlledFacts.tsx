import { CheckCircle2, History, TriangleAlert } from 'lucide-react';
import {
  actorText,
  choices,
  fieldKinds,
  limits,
  reference,
  scopeKeys,
  scopeLabels,
  scopeLimits,
} from './controlledModel';
import type {
  ControlledActor,
  ControlledDetail,
  ControlledField,
  ControlledPublication,
  ControlledScope,
} from './generated/types.gen';

const examples: ControlledScope = {
  part: 'FAB-001',
  job: 'WO-26',
  serial: '31',
  operation: '1 · Finish',
  order_number: 'SO-43',
  model: 'Lift',
  bom_revision: 'D',
  occurrence: 'ROOT/010/020',
};

export function ScopeInputs({
  scope,
  change,
  locked = {},
  issue = false,
  forms = false,
}: {
  scope: ControlledScope;
  change: (next: ControlledScope) => void;
  locked?: ControlledScope;
  issue?: boolean;
  forms?: boolean;
}) {
  return (
    <div className="cd-grid">
      {scopeKeys.map((key) => {
        const length = Array.from(scope[key]?.trim() ?? '').length;
        const over = length - scopeLimits[key];
        const required =
          (issue && forms && (key === 'operation' || key === 'job' || key === 'serial')) ||
          (Boolean(scope.occurrence) &&
            (key === 'part' || key === 'bom_revision' || key === 'operation'));
        return (
          <label key={key}>
            {scopeLabels[key]}
            {required ? ' *' : ''}
            <input
              name={key}
              placeholder={examples[key] ?? undefined}
              aria-invalid={over > 0 || undefined}
              required={required}
              readOnly={Boolean(locked[key])}
              value={scope[key] ?? ''}
              onChange={(e) => change({ ...scope, [key]: e.target.value })}
            />
            {over > 0 && (
              <small role="alert">
                {length} of {scopeLimits[key]} characters. Check the full reference before continuing.
              </small>
            )}
          </label>
        );
      })}
    </div>
  );
}

export function ScopeFacts({ scope }: { scope: ControlledScope }) {
  const keys = scopeKeys.filter((key) => scope[key]);
  if (!keys.length) return <p className="cd-muted">No specific work references.</p>;
  return (
    <dl className="cd-scope">
      {keys.map((key) => (
        <div key={key}>
          <dt>{scopeLabels[key]}</dt>
          <dd>{scope[key]}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Attribution({ actor }: { actor: ControlledActor }) {
  return (
    <span title={actor.sid}>
      <time dateTime={actor.at}>{actorText(actor)}</time>
    </span>
  );
}

export function PublicationStatus({ publication: p }: { publication: ControlledPublication }) {
  const current = p.status === 'current';
  const Status = current ? CheckCircle2 : p.withdrawn ? TriangleAlert : History;
  return (
    <span className={current ? 'cd-good' : 'cd-flag'}>
      <Status size={15} aria-hidden="true" />
      {current ? 'Approved' : p.withdrawn ? 'Withdrawn' : 'Superseded'}
    </span>
  );
}

export function RevisionNotice({ detail }: { detail: ControlledDetail }) {
  const p = detail.publication;
  if (p.status === 'current') return null;
  return (
    <div className="cd-warning">
      {p.withdrawn && (
        <p>
          <strong>
            Withdrawn by <Attribution actor={p.withdrawn} />
          </strong>{' '}
          · {p.withdrawal_reason}
        </p>
      )}
      {p.latest_revision !== p.revision && (
        <p>
          Rev {p.latest_label} supersedes {reference(p)}.{' '}
          {detail.link
            ? 'This work keeps the pinned revision. Review the change with a supervisor.'
            : 'Open the latest revision before starting new work.'}
        </p>
      )}
      {p.withdrawn && <p>Retained for evidence only. Do not use for new work.</p>}
    </div>
  );
}

export function FieldSummary({ field }: { field: ControlledField }) {
  return (
    <span className="cd-muted">
      {[
        fieldKinds[field.kind],
        field.unit,
        limits(field),
        choices(field).join(' / '),
        field.required ? 'Required' : 'Optional',
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  );
}

export function ReadInstructions({ detail }: { detail: ControlledDetail }) {
  return (
    <>
      <ScopeFacts scope={detail.link?.scope ?? detail.publication.scope} />
      {detail.definition.instructions && (
        <p className="cd-preserve">{detail.definition.instructions}</p>
      )}
      {detail.link && (
        <div className="cd-subtle">
          <p>
            {detail.publication.kind === 'form' ? 'Issued' : 'Pinned'} by{' '}
            <Attribution actor={detail.link.issued} />
          </p>
          {detail.link.note && <p className="cd-preserve">{detail.link.note}</p>}
        </div>
      )}
    </>
  );
}
