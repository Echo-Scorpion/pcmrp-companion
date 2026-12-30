import { useEffect, useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { checkBookAccess } from './bookBasis';
import { searchServiceAssemblies } from './client';
import type { BookSelectionCheck, BookUnitCheck, ServiceContext } from './generated/types.gen';
import './bookReview.css';

type Props = {
  selection: BookSelectionCheck;
  context: ServiceContext;
  generation?: string;
  online: boolean;
  automatic: boolean;
  onAccessLost: () => void;
};

type Checks = {
  units: BookUnitCheck[];
  date: string;
  stale: boolean;
};

// Read one published plan across all selected units. This request never owns
// Book admission, warning acknowledgement, packet generation or print status.
async function loadChecks(
  { selection, context, generation, onAccessLost }: Props,
  signal: AbortSignal,
): Promise<Checks> {
  const units: BookUnitCheck[] = [];
  let basis: string | undefined;
  for (;;) {
    signal.throwIfAborted();
    const reply = await searchServiceAssemblies({
      headers: { 'X-PCMRP-Contract': 'companion-v1' },
      body: { book_selection: selection, offset: units.length, limit: 50 },
      signal,
    });
    signal.throwIfAborted();
    checkBookAccess(reply, context, onAccessLost);
    const { data } = reply;
    const page = data?.result;
    if (
      !data ||
      data.contract !== 'companion-v1' ||
      !page?.unit_checks?.length ||
      (generation && generation !== data.generation_id) ||
      !Number.isSafeInteger(page.total) ||
      page.total > 10000 ||
      units.length + page.unit_checks.length > page.total
    )
      throw new Error('Unit check unavailable.');
    const identity = [
      data.generation_id,
      data.policy_revision,
      page.business_date,
      page.total,
    ].join(':');
    if (basis && identity !== basis) throw new Error('Inventory changed during the check.');
    basis = identity;
    units.push(...page.unit_checks);
    if (units.length === page.total) {
      return {
        units,
        date: page.business_date,
        stale: data.freshness.offline || data.freshness.is_stale,
      };
    }
  }
}

const issue = {
  part: 'Still a Part. Ask Engineering to review the assembly.',
  missing: 'No Inventory record. Check the number or non-stock line.',
  order_missing: 'No open lines. Check the Sales Order.',
  no_bom: 'No effective BOM. Ask Engineering to review.',
  review: 'Check assembly and sourcing with Engineering.',
  assembly: 'Assembly',
};

function attention(unit: BookUnitCheck) {
  return (
    unit.status !== 'assembly' || !!unit.missing_count || unit.shortage_count !== 0 || !unit.need_by
  );
}

function parts(numbers: string[], count: number) {
  return numbers.join(', ') + (count > numbers.length ? ` and ${count - numbers.length} more` : '');
}

export default function BookReadiness(props: Props) {
  const id = useId();
  const { online } = props;
  // The parent keys this component by operator, selection and published basis.
  const [request] = useState(props);
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState(props.automatic);
  const [checks, setChecks] = useState<Checks | null>(null);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(50);
  const [issuesOnly, setIssuesOnly] = useState(false);

  useEffect(() => {
    if (!online || !requested || checks || failed) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Coalesce rapid selections. Preparation uses its own timer and never waits.
    const timer = window.setTimeout(() => {
      void loadChecks(request, signal).then(
        (result) => {
          if (!signal.aborted) setChecks(result);
        },
        () => {
          if (!signal.aborted) setFailed(true);
        },
      );
    }, 80);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request, requested, online, checks, failed]);

  const flagged = checks?.units.filter(attention) ?? [];
  const issues = flagged.length;
  const visible = issuesOnly ? flagged : (checks?.units ?? []);
  const summary = !requested
    ? 'Check current Inventory'
    : failed
      ? 'Check unavailable'
      : !checks
        ? 'Checking Inventory…'
        : issues
          ? `${issues} ${issues === 1 ? 'needs' : 'need'} attention${checks.stale ? ' · Older source' : ''}`
          : checks.stale
            ? 'Inventory may be out of date'
            : 'No issues found';

  return (
    <section className="book-check" aria-label="Unit readiness">
      <button
        type="button"
        className="book-check-toggle"
        disabled={!online && !checks && !open}
        aria-controls={id}
        aria-expanded={open}
        onClick={() => {
          setRequested(true);
          setOpen(!open);
        }}
      >
        {open ? (
          <ChevronDown aria-hidden="true" size={16} />
        ) : (
          <ChevronRight aria-hidden="true" size={16} />
        )}
        Unit readiness
        <span aria-live="polite" data-caution={!online || !!issues || checks?.stale || failed}>
          {online ? summary : checks ? 'Offline · last check' : 'Offline'}
        </span>
        <small>Advisory</small>
      </button>
      <div id={id} hidden={!open} className="book-check-body">
        <p>
          {checks && `Inventory for ${checks.date}. `}
          {checks?.stale && 'The published source may be out of date. '}
          This check does not release work or prevent printing.
        </p>
        {failed && (
          <p>
            The current selection could not be checked. You can continue with the Book.{' '}
            <button
              type="button"
              className="book-text-btn"
              disabled={!online}
              onClick={() => setFailed(false)}
            >
              Retry check
            </button>
          </p>
        )}
        {checks && issues > 0 && issues < checks.units.length && (
          <label className="book-unit-filter">
            <input
              type="checkbox"
              checked={issuesOnly}
              onChange={(event) => {
                setIssuesOnly(event.target.checked);
                setLimit(50);
              }}
            />
            Needs attention only
          </label>
        )}
        {checks && (
          <div
            className="book-check-list"
            role="region"
            aria-label="Selected unit details"
            tabIndex={0}
          >
            {visible.slice(0, limit).map((unit, i) => (
              <div key={i} className="book-check-line">
                <div>
                  <strong>{unit.part_number ?? unit.sales_order}</strong>
                  {unit.part_number && unit.sales_order && <span>Order {unit.sales_order}</span>}
                </div>
                <span>{unit.need_by ? `Needed ${unit.need_by}` : 'Date unknown'}</span>
                <div>
                  <strong>{issue[unit.status]}</strong>
                  {!!unit.missing_count && (
                    <span>Missing records · {parts(unit.missing_parts, unit.missing_count)}</span>
                  )}
                  {unit.shortage_count === null && <span>Availability unknown</span>}
                  {!!unit.short_parts.length && (
                    <span>
                      Short in plan ·{' '}
                      {parts(unit.short_parts, unit.shortage_count ?? unit.short_parts.length)}
                    </span>
                  )}
                  {unit.shortage_count === 0 && (
                    <span>No component shortages in the published plan</span>
                  )}
                </div>
              </div>
            ))}
            {limit < visible.length && (
              <button type="button" className="book-text-btn" onClick={() => setLimit(limit + 50)}>
                Show more units
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
