import { useState } from 'react';
import { ControlledAccess, type ControlledRights } from './ControlledAccess';
import { cleanScope, reference, selectionFor, workflow } from './controlledModel';
import { useControlledLoad } from './useControlledTask';
import type { ControlledPageProps, ControlledSystem, WorkSelection } from './controlledClient';
import type { ControlledScope } from './generated/types.gen';
import './controlled.css';

type Props = Pick<ControlledPageProps, 'active' | 'session'> & {
  system: ControlledSystem;
  target: ControlledScope;
  onOpen: (selection?: WorkSelection) => void;
};

function LinkedWork({ client, target, onOpen, supervisor }: Props & ControlledRights) {
  const [offset, setOffset] = useState(0);
  return (
    <Records
      key={offset}
      client={client}
      target={target}
      onOpen={onOpen}
      supervisor={supervisor}
      offset={offset}
      page={setOffset}
    />
  );
}

function Records({
  client,
  target,
  onOpen,
  supervisor,
  offset,
  page,
}: Pick<Props, 'target' | 'onOpen'> &
  Pick<ControlledRights, 'client' | 'supervisor'> & {
    offset: number;
    page: (offset: number) => void;
  }) {
  const forms = client.system === 'forms';
  const { data, error, retry } = useControlledLoad((signal) =>
    client.list({ view: 'links', scope: target, offset }, signal),
  );
  return (
    <section className="cd-linked" aria-label={forms ? 'Issued forms' : 'Pinned documents'}>
      <strong>{forms ? 'Issued forms' : 'Pinned documents'}</strong>
      {error ? (
        <div role="alert">
          {error}{' '}
          <button className="workspace-button" type="button" onClick={retry}>
            Retry
          </button>
        </div>
      ) : !data ? (
        <span role="status">Checking…</span>
      ) : data.items.length ? (
        data.items.map((item) => (
          <button
            key={item.link!.link_id}
            type="button"
            className="workspace-button"
            onClick={() => onOpen(selectionFor(item))}
          >
            {reference(item.publication)} · {item.publication.title} · {workflow(item)}
            {item.publication.withdrawn && ' · Withdrawn'}
            {item.publication.status !== 'current' && ' · Needs review'}
            {Boolean(item.link?.exceptions.length) && ' · Exception'}
          </button>
        ))
      ) : (
        <span>None linked to this work</span>
      )}
      {offset > 0 && (
        <button type="button" className="workspace-button" onClick={() => page(offset - 30)}>
          Previous
        </button>
      )}
      {data?.next_offset != null && (
        <button type="button" className="workspace-button" onClick={() => page(data.next_offset!)}>
          Next
        </button>
      )}
      {supervisor && (
        <button type="button" className="workspace-button" onClick={() => onOpen()}>
          {forms ? 'Choose a template' : 'Choose a document'}
        </button>
      )}
    </section>
  );
}

// Host passes the same target back to the page. The link ID (never a filename
// or the latest revision number) opens exactly what this work received.
export default function ControlledWorkLinks(props: Props) {
  const target = cleanScope(props.target);
  if (!(target.job || target.part || target.serial)) return null;
  return (
    <ControlledAccess {...props} compact>
      {(rights) => (
        <LinkedWork key={JSON.stringify(target)} {...props} target={target} {...rights} />
      )}
    </ControlledAccess>
  );
}
