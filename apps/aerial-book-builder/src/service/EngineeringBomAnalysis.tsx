import { revisionName } from './bomRevisionLabel';
import { useEffect, useState } from 'react';
import { MaterialImpactPanel } from './MaterialImpactPanel';
import BomFindResults from './BomFindResults';
import type { RevealBomLine } from './bomEditorPaths';
import BomDesignComparison from './BomDesignComparison';
import { validBuildQuantity } from './bomDesignChoices';
import { BomApprovedAlternatives } from './BomOccurrenceReports';
import BomSupplyExposure from './BomSupplyExposure';
import BomMaterialEstimate from './BomMaterialEstimate';
import BomUsageResults, { UsageWarnings } from './BomUsageResults';
import BomReportPreview from './BomReportPreview';
import type { BomExcelSource } from './bomStructureExcel';
import { readBomAnalysis, type BomAuthority } from './engineeringBomAnalysisClient';
import { officialSlots, sameCommentSlots } from './nativeBomComments';
import { buildEngineeringReport, type ReportForm } from './engineeringBomReport';
import type {
  BomAnalysis,
  BomAnalysisQuery,
  EngineeringBom,
  EngineeringBomLine,
} from './generated/types.gen';
import './engineeringBomAnalysis.css';

type Props = {
  excel?: BomExcelSource;
  authority: BomAuthority;
  active?: boolean;
  mode: Mode;
  bom: EngineeringBom;
  headerComment?: string;
  nativeComments?: string[];
  branchChoices?: BomAnalysisQuery['branch_choices'];
  lines?: EngineeringBomLine[];
  onOpenParent?: (number: string) => void;
  onReveal?: RevealBomLine;
};
type Mode = BomAnalysisQuery['mode'];
const labels: Record<Mode, string> = {
  find: 'Find in entire BOM',
  where_used: 'Where used',
  structure: 'Quantities & reports',
  planning: 'Material impact',
};

function dateInput() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

export default function EngineeringBomAnalysis({
  excel,
  authority,
  active = true,
  mode,
  bom,
  lines,
  headerComment,
  nativeComments,
  branchChoices,
  onOpenParent,
  onReveal,
}: Props) {
  const [asOf, setAsOf] = useState(dateInput);
  const [quantity, setQuantity] = useState('1');
  const [drafts, setDrafts] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<ReportForm>('single');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: BomAnalysis; error?: string } | null>(
    null,
  );
  const input =
    active && !comparing && mode && lines && asOf && validBuildQuantity(Number(quantity))
      ? JSON.stringify({
          mode,
          parent_part_number: bom.parent_part_number,
          source_fingerprint: bom.source_fingerprint,
          editor_revision: mode === 'where_used' ? undefined : bom.draft?.revision,
          lines:
            lines.length === bom.source_lines.length &&
            lines.every((r, i) =>
              Object.entries(r).every(
                ([k, v]) => bom.source_lines[i][k as keyof EngineeringBomLine] === v,
              ),
            )
              ? undefined
              : lines,
          as_of: asOf,
          build_quantity: mode === 'structure' ? Number(quantity) : 1,
          use_child_drafts: drafts,
          branch_choices: mode === 'structure' || mode === 'find' ? branchChoices : undefined,
        } satisfies BomAnalysisQuery)
      : '';
  useEffect(() => {
    if (!input) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        void readBomAnalysis(authority, JSON.parse(input), controller.signal)
          .then((data) => setResult({ key: input, data }))
          .catch((error: unknown) => {
            if (!controller.signal.aborted)
              setResult({
                key: input,
                error: error instanceof Error ? error.message : 'Could not load the BOM.',
              });
          });
      },
      mode === 'planning' ? 0 : 100,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [input, authority, attempt, mode]);
  const current = input && result?.key === input ? result : null;
  const data = current?.data;
  const saved = bom.draft?.lines ?? bom.source_lines;
  const edited =
    lines &&
    (lines.length !== saved.length ||
      lines.some((r, i) =>
        Object.entries(r).some(([k, v]) => saved[i]?.[k as keyof EngineeringBomLine] !== v),
      ));
  const savedNative = bom.draft?.routing_edit?.slots ?? officialSlots(bom.source_routing);
  const label = [
    edited ||
    (nativeComments && savedNative && !sameCommentSlots(nativeComments, savedNative)) ||
    (headerComment !== undefined &&
      headerComment !== (bom.draft?.header_comment ?? bom.source_comment ?? ''))
      ? 'Unsaved changes'
      : null,
    bom.draft ? revisionName(bom.draft.revision_label) : 'pc/MRP source',
    bom.draft?.saved_at?.slice(0, 10),
    ...(branchChoices?.length && (mode === 'structure' || mode === 'find')
      ? ['Displayed branch versions retained']
      : []),
    drafts ? 'Other children use available Preliminaries' : 'Other children use pc/MRP source',
  ]
    .filter(Boolean)
    .join(' · ');
  const report =
    mode === 'structure' && data
      ? buildEngineeringReport(form, data, bom, label, headerComment, nativeComments)
      : null;
  return (
    <section className="engineering-analysis" aria-label="BOM analysis">
      <h3 className="bom-task-title">{labels[mode]}</h3>
      {mode && (
        <div className="ea-work">
          <div className="ea-options">
            {mode !== 'find' && (
              <label>
                As of <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
              </label>
            )}
            {mode === 'structure' && (
              <label>
                Build quantity{' '}
                <input
                  type="number"
                  min="0"
                  max="1000000"
                  aria-invalid={!validBuildQuantity(Number(quantity))}
                  step="any"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </label>
            )}
            {!comparing && (
              <label>
                <input
                  type="checkbox"
                  checked={drafts}
                  onChange={(e) => setDrafts(e.target.checked)}
                />{' '}
                Include Preliminary child BOMs
              </label>
            )}
            {(mode === 'structure' || mode === 'find') && (
              <button
                type="button"
                className="settings-button"
                aria-pressed={comparing}
                onClick={() => setComparing(!comparing)}
              >
                {comparing ? 'Return to single BOM' : 'Compare designs'}
              </button>
            )}
          </div>
          {active && comparing && (
            <BomDesignComparison
              key={JSON.stringify([
                bom.parent_part_number,
                bom.source_fingerprint,
                bom.draft?.revision,
              ])}
              authority={authority}
              bom={bom}
              lines={lines}
              branchChoices={branchChoices}
              initialDrafts={drafts}
              asOf={mode === 'find' ? null : asOf}
              quantity={mode === 'find' ? 1 : Number(quantity)}
              search={search}
              onSearch={setSearch}
              onOpen={onOpenParent}
            />
          )}
          {!input && !comparing && (
            <p role="status">
              {!lines
                ? 'Check the quantities and date ranges in Components before running this preview.'
                : !asOf
                  ? 'Choose a date to run this preview.'
                  : 'Enter a build quantity above zero, up to 1,000,000.'}
            </p>
          )}
          {input && !current && <p role="status">Preparing {labels[mode].toLowerCase()}…</p>}
          {current?.error && (
            <p role="alert">
              {current.error}{' '}
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setAttempt((a) => a + 1);
                }}
              >
                Retry
              </button>
            </p>
          )}
          {data && <UsageWarnings warnings={data.warnings} />}
          {mode === 'find' && data && (
            <BomFindResults
              rows={data.rows ?? []}
              parent={bom.parent_part_number}
              onOpen={onOpenParent}
              onReveal={onReveal}
              query={search}
              setQuery={setSearch}
            />
          )}
          {mode === 'where_used' && data && <BomUsageResults data={data} onOpen={onOpenParent} />}
          {mode === 'where_used' && data && (
            <BomSupplyExposure
              authority={authority}
              data={data}
              drafts={drafts}
              fingerprint={bom.source_fingerprint}
            />
          )}
          {mode === 'where_used' && data && (
            <BomApprovedAlternatives
              authority={authority}
              part={bom.parent_part_number}
              date={data.as_of}
            />
          )}
          {mode === 'planning' && data?.materials && data.materials.length > 0 && (
            <BomMaterialEstimate authority={authority} input={input} materials={data.materials} />
          )}
          {mode === 'planning' && data && (
            <MaterialImpactPanel
              data={data}
              branchSpecific={!!branchChoices?.some((choice) => choice.revision > 0)}
              hasEdits={!!(input && JSON.parse(input).lines) || drafts}
            />
          )}
          {report && (
            <BomReportPreview
              excel={
                excel && (form === 'single' || form === 'exploded')
                  ? {
                      ...excel,
                      initial: {
                        level: form === 'single' ? 'first' : 'all',
                        depth: '2',
                        quantity,
                        asOf,
                        dated: true,
                        drafts,
                      },
                    }
                  : undefined
              }
              source={data}
              part={bom.parent_part_number}
              report={report}
              form={form}
              setForm={setForm}
            />
          )}
        </div>
      )}
    </section>
  );
}
