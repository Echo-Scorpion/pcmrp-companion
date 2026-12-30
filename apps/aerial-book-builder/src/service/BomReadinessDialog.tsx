import { useEffect, useState, type ReactNode } from 'react';
import { LookupDialog } from './LookupDialog';
import { OpenComponentPart } from './CreateBomComponent';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { BomBlockerResults, BomBuildDateResults } from './BomReadinessView';
import {
  confirmReadiness,
  type ReadinessQuery,
  type ReadinessResult,
  type RootPlacement,
} from './bomReadiness';
import type {
  BomCatalogRow,
  BomComponentBlocker,
  EngineeringBom,
  ReadBomBuildDate,
  TraceBomComponents,
} from './generated/types.gen';
import './bomReadiness.css';

type Authority = Parameters<typeof readBomWorkspace>[0];

function Projection({
  query,
  authority,
  roots,
  action,
}: {
  query: ReadinessQuery;
  authority: Authority;
  roots?: RootPlacement[];
  action?: (item: BomComponentBlocker) => ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ report: ReadinessResult } | { error: string }>();
  useEffect(() => {
    const request = new AbortController();
    void readBomWorkspace(authority, query, request.signal)
      .then((report) => {
        if (request.signal.aborted) return;
        confirmReadiness(query, report, roots);
        setLoaded({ report });
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted)
          setLoaded({
            error: reason instanceof Error ? reason.message : 'Could not check the BOM.',
          });
      });
    return () => request.abort();
  }, [query, authority, roots, attempt]);
  if (!loaded) return <p role="status">Checking saved BOMs…</p>;
  return (
    <>
      {'error' in loaded ? (
        <p role="alert">{loaded.error}</p>
      ) : loaded.report.action === 'build_date' ? (
        <BomBuildDateResults report={loaded.report} />
      ) : (
        <BomBlockerResults report={loaded.report} action={action} />
      )}
      <footer>
        <button
          type="button"
          onClick={() => {
            setLoaded(undefined);
            setAttempt((n) => n + 1);
          }}
        >
          Check again
        </button>
      </footer>
    </>
  );
}

export function BomBuildDateDialog({
  row,
  authority,
  onClose,
}: {
  row: BomCatalogRow;
  authority: Authority;
  onClose: () => void;
}) {
  const [day, setDay] = useState('');
  const [query, setQuery] = useState<ReadBomBuildDate>();
  return (
    <LookupDialog
      title={'Build date · ' + row.part_number}
      closeLabel="Close build date"
      onClose={onClose}
    >
      <div className="br-panel">
        <form
          className="br-read"
          onSubmit={(event) => {
            event.preventDefault();
            if (day && !query)
              setQuery({
                action: 'build_date',
                parent_part_number: row.part_number,
                source_revision: row.source_revision,
                as_of: day,
              });
          }}
        >
          <label>
            Build date
            <input
              type="date"
              value={day}
              required
              min="0001-01-01"
              max="9999-12-31"
              onChange={(event) => {
                setDay(event.target.value);
                setQuery(undefined);
              }}
            />
          </label>
          <button type="submit" disabled={!day || !!query}>
            Check date
          </button>
          <span>
            {row.description} · Source revision {row.source_revision || 'unrecorded'}
          </span>
        </form>
        {query ? (
          <Projection query={query} authority={authority} />
        ) : (
          <p>Choose a build day to compare the capture, approved revision and pending changes.</p>
        )}
      </div>
    </LookupDialog>
  );
}

export function BomBlockerButton({
  bom,
  authority,
  onOpen,
  onOpenPart,
}: {
  bom: EngineeringBom;
  authority: Authority;
  onOpen: (part: string) => void;
  onOpenPart?: (part: string, proposalId?: string) => void;
}) {
  const [query, setQuery] = useState<TraceBomComponents>();
  const draft = bom.draft;
  if (!draft || draft.source_fingerprint !== bom.source_fingerprint) return null;
  function close() {
    setQuery(undefined);
  }
  function action(row: BomComponentBlocker) {
    const { part_number: number, request } = row;
    if (request.kind === 'bom')
      return (
        <button
          type="button"
          onClick={() => {
            close();
            onOpen(number);
          }}
        >
          Open {number}
        </button>
      );
    if (!request.proposal_id || !onOpenPart) return null;
    return (
      <OpenComponentPart
        part={number}
        proposalId={request.proposal_id}
        authority={authority}
        onOpen={(part, proposalId) => {
          close();
          onOpenPart(part, proposalId);
        }}
      />
    );
  }
  return (
    <>
      <button
        className="bom-link"
        type="button"
        onClick={() =>
          setQuery({
            action: 'component_blockers',
            parent_part_number: bom.parent_part_number,
            source_revision: bom.source_revision,
            expected_revision: draft.revision,
            source_fingerprint: bom.source_fingerprint,
          })
        }
      >
        Trace blockers
      </button>
      {query && (
        <LookupDialog
          title={'Component approvals · ' + bom.parent_part_number}
          closeLabel="Close dependency trace"
          onClose={close}
        >
          <div className="br-panel">
            <Projection query={query} authority={authority} roots={draft.lines} action={action} />
          </div>
        </LookupDialog>
      )}
    </>
  );
}
