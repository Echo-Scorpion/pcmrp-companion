import { useState } from 'react';
import { openBom } from './engineeringBomClient';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { useBomOperation, type Authority } from './bomWorkflowShared';
import { UsageWarnings } from './BomUsageResults';
import BomDesignResults from './BomDesignResults';
import type {
  BomAuditEvent,
  CompareDesigns,
  DesignComparison,
  DesignSelection,
  EngineeringBom,
} from './generated/types.gen';
import {
  designRevisionOptions,
  designSource,
  validBuildQuantity,
  type Choice,
} from './bomDesignChoices';
import './bomDesignComparison.css';

type Props = {
  authority: Authority;
  bom: EngineeringBom;
  lines?: NonNullable<DesignSelection['working_lines']>;
  branchChoices?: DesignSelection['branch_choices'];
  initialDrafts: boolean;
  quantity: number;
  asOf: string | null;
  search: string;
  onSearch: (value: string) => void;
  onOpen?: (part: string) => void;
};

function RevisionPicker({
  authority,
  bom,
  side,
  choice,
  change,
  workingAvailable,
}: Pick<Props, 'authority' | 'bom'> & {
  side: string;
  choice?: Choice;
  change: (item?: Choice) => void;
  workingAvailable: boolean;
}) {
  const [part, setPart] = useState(bom.parent_part_number);
  const [loaded, setLoaded] = useState(bom);
  const [events, setEvents] = useState<BomAuditEvent[]>([]);
  const [next, setNext] = useState(0);
  const { busy, error, run } = useBomOperation();
  const number = part.trim().toUpperCase();
  const valid = number === loaded.parent_part_number;
  const { options, unconfirmed } = designRevisionOptions(
    loaded,
    workingAvailable ? bom : undefined,
    events,
  );
  const selected = options.findIndex(
    ({ value }) =>
      value.revision === choice?.revision &&
      value.source_revision === choice?.source_revision &&
      !!value.working === !!choice?.working,
  );
  function load(offset: number) {
    void run(
      async (signal) => {
        const candidate = offset ? loaded : await openBom(authority, number, signal);
        const history = await readBomWorkspace(
          authority,
          {
            action: 'history',
            parent_part_number: number,
            source_revision: candidate.source_revision,
            all_revisions: true,
            offset,
            limit: 100,
          },
          signal,
        );
        return { candidate, history };
      },
      ({ candidate, history }) => {
        setLoaded(candidate);
        setEvents((prev) => (offset ? [...prev, ...history.rows] : history.rows));
        setNext(offset + history.rows.length < history.total ? offset + history.rows.length : 0);
        if (!offset)
          change({
            ...designSource(candidate),
            revision: candidate.new_design ? candidate.draft?.revision : undefined,
            use_child_drafts: choice?.use_child_drafts,
          });
      },
    );
  }
  return (
    <fieldset className="bdc-picker" disabled={busy}>
      <legend>{side} design</legend>
      <label>
        Assembly number
        <input
          value={part}
          maxLength={256}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && number && !busy) {
              event.preventDefault();
              load(0);
            }
          }}
          onChange={(e) => {
            setPart(e.target.value.toUpperCase());
            setNext(0);
            change();
          }}
        />
      </label>
      <button type="button" className="settings-button" disabled={!number} onClick={() => load(0)}>
        {busy ? 'Loading…' : 'Load revisions'}
      </button>
      <label>
        Revision
        <select
          disabled={!valid}
          value={choice ? selected : -1}
          onChange={(e) => {
            const picked = options[Number(e.target.value)];
            if (picked) change({ ...picked.value, use_child_drafts: choice?.use_child_drafts });
          }}
        >
          {(!valid || selected < 0 || !choice) && (
            <option value={-1}>Load revisions to choose</option>
          )}
          {valid &&
            options.map(({ label }, i) => (
              <option key={i} value={i}>
                {label}
              </option>
            ))}
        </select>
      </label>
      {next > 0 && (
        <button className="settings-button" type="button" onClick={() => load(next)}>
          More saved revisions
        </button>
      )}
      {unconfirmed && (
        <p role="status">
          Some earlier saves have no confirmed source revision and cannot be compared.
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={!!choice?.use_child_drafts}
          disabled={!choice}
          onChange={(e) => choice && change({ ...choice, use_child_drafts: e.target.checked })}
        />
        Include Preliminary children
      </label>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}

export default function BomDesignComparison(props: Props) {
  const { bom, initialDrafts, asOf, quantity, lines, branchChoices, authority } = props;
  const [left, setLeft] = useState<Choice | undefined>(() => ({
    ...designSource(bom),
    revision: bom.new_design ? bom.draft?.revision : undefined,
  }));
  const [right, setRight] = useState<Choice | undefined>(() =>
    lines
      ? { ...designSource(bom), working: true, use_child_drafts: initialDrafts }
      : { ...designSource(bom), revision: bom.draft?.revision, use_child_drafts: initialDrafts },
  );
  const [match, setMatch] = useState<CompareDesigns['match']>('part');
  function selected({ working, ...value }: Choice): DesignSelection {
    return working
      ? {
          ...value,
          working_lines: lines,
          editor_revision: bom.draft?.revision,
          branch_choices: branchChoices,
        }
      : value;
  }
  const query: CompareDesigns | undefined =
    left &&
    right &&
    (!(left.working || right.working) || lines) &&
    validBuildQuantity(quantity) &&
    asOf !== ''
      ? {
          action: 'compare_designs',
          before: selected(left),
          after: selected(right),
          as_of: asOf,
          build_quantity: quantity,
          match,
        }
      : undefined;
  const input = JSON.stringify(query);
  return (
    <div className="ea-result-work bdc-work">
      <div className="bdc-pickers">
        <RevisionPicker
          authority={authority}
          bom={bom}
          workingAvailable={false}
          side="Left"
          choice={left}
          change={setLeft}
        />
        <RevisionPicker
          authority={authority}
          bom={bom}
          workingAvailable={!!lines}
          side="Right"
          choice={right}
          change={setRight}
        />
      </div>
      <div className="ea-view-tools">
        <label className="ea-field">
          Match by
          <select
            value={match}
            onChange={(e) => setMatch(e.target.value as CompareDesigns['match'])}
          >
            <option value="part">Part within parent</option>
            <option value="item">Item within parent</option>
            <option value="occurrence">Exact occurrence only</option>
          </select>
        </label>
        <p className="ea-caption">
          Surviving occurrences match first. Only changes in their relative order count as moves.
          {asOf === null && ' Search includes all effective dates.'}
        </p>
      </div>
      {query && new TextEncoder().encode(input).length < 256 * 1024 - 32 ? (
        <RunComparison key={input} query={query} {...props} />
      ) : (
        <div>
          <button type="button" disabled className="settings-button ea-primary">
            Run comparison
          </button>
          <p role="status">
            {query
              ? 'This working list is too large. Compare a saved revision instead.'
              : 'Load both designs. Enter a date and a build quantity above zero, up to 1,000,000.'}
          </p>
        </div>
      )}
    </div>
  );
}

function RunComparison({
  query,
  authority,
  search,
  onSearch,
  onOpen,
}: Props & { query: CompareDesigns }) {
  const [comparison, setComparison] = useState<DesignComparison>();
  const { busy, error, run } = useBomOperation();
  return (
    <>
      <div>
        <button
          type="button"
          disabled={busy}
          className="settings-button ea-primary"
          onClick={() => {
            setComparison(undefined);
            void run((signal) => readBomWorkspace(authority, query, signal), setComparison);
          }}
        >
          {busy ? 'Comparing…' : 'Run comparison'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {comparison && (
        <>
          <UsageWarnings warnings={comparison.warnings} />
          <BomDesignResults
            data={comparison}
            part={query.before.parent_part_number}
            search={search}
            onSearch={onSearch}
            onOpen={onOpen}
          />
        </>
      )}
    </>
  );
}
