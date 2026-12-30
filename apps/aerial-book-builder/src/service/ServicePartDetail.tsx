import { InventoryLinks } from './CompanyWorkLinks';
import { quantityAttributes } from '../lib/quantityAttributes';
import { PartNumberLink } from './PartNumberLink';
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { PartTypeAssignmentBadge } from './PartTypeBadge';
import { StockTargetWarning } from './StockTargetWarning';
import { SupplierQuoteNavigation } from './supplierQuoteSeed';
import { ChevronDown, FileText, Files, GitBranch, Settings2, X } from 'lucide-react';
import { readPartPlanning, readWhereUsed } from './client';
import type { DetailResponse, InventoryResponse, UsageResponse } from './generated/types.gen';
import type { InventoryPart } from '../pages/inventoryTypes';
import { PurchaseTimingNotice } from '../components/PurchaseTimingNotice';
import { QuantityCell } from '../components/QuantityCell';
import { sameContext } from '../lib/remoteProtocol';
import { UserAccessContext, canViewPurchasing, hasPermission } from './userAccess';
import { InventorySupplierPricing } from './InventorySupplierPricing';
import { InventoryPurchasing } from './InventoryPurchasing';
import { OrderNavigation } from './purchaseNavigation';
import { StockTimelinePanel } from './StockTimelinePanel';
import { CountReviewPanel } from './CountReviewPanel';
import { LotTracePanel } from './LotTracePanel';
import { departmentIndex, menuKey } from './workspaceMenuKeys';
import { planningBasis } from './purchasingPlan';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const allDetailTabs = ['Inventory', 'Pricing', 'Purchasing'] as const;
export type PartDetailTab = (typeof allDetailTabs)[number];

export function ServicePartDetail({
  part,
  view,
  online,
  active,
  tab: selectedTab,
  onTabChange,
  onAccessLost,
  panelRef,
  showUsage,
  onShowUsage,
  onFindDrawings,
  onOpenBom,
  onEdit,
  onClose,
}: {
  part: InventoryPart;
  view: InventoryResponse;
  online: boolean;
  active: boolean;
  tab: PartDetailTab;
  onTabChange: (next: PartDetailTab) => void;
  onAccessLost: () => void;
  panelRef: Ref<HTMLElement>;
  showUsage: boolean;
  onShowUsage: (open: boolean) => void;
  onFindDrawings: () => void;
  onOpenBom: () => void;
  onEdit?: () => void;
  onClose: () => void;
}) {
  const access = useContext(UserAccessContext);
  const buyer = canViewPurchasing(view, access);
  const canTrace = hasPermission(view, access, 'purchasing');
  const orderNavigation = useContext(OrderNavigation);
  const detailTabs: readonly PartDetailTab[] = buyer
    ? orderNavigation
      ? allDetailTabs
      : ['Inventory', 'Pricing']
    : ['Inventory'];
  const tab = detailTabs.includes(selectedTab) ? selectedTab : 'Inventory';
  const openQuote = useContext(SupplierQuoteNavigation);
  const tabId = useId();
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = departmentIndex(
      menuKey(event.nativeEvent),
      index,
      detailTabs.length,
      getComputedStyle(event.currentTarget).direction === 'rtl',
    );
    if (next === undefined) return;
    event.preventDefault();
    tabButtons.current[next]?.focus();
    onTabChange(detailTabs[next]);
  }
  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [error, setError] = useState('');
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [usageError, setUsageError] = useState('');
  const generation = view.generation_id,
    revision = view.policy_revision,
    role = view.role;
  const basis = planningBasis(view);
  const instance = view.context.instance_id,
    actor = view.context.actor_sid;
  useEffect(() => {
    if (!online) return;
    const abort = new AbortController();
    void readPartPlanning({ headers, body: { part_number: part.partno }, signal: abort.signal })
      .then((reply) => {
        if (abort.signal.aborted) return;
        if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
          onAccessLost();
          return;
        }
        if (!reply.data || reply.response?.status !== 200) {
          setDetail(null);
          setError('Part details could not be loaded.');
          return;
        }
        if (
          !sameContext(reply.data.context, { instance_id: instance, actor_sid: actor }) ||
          reply.data.role !== role
        ) {
          onAccessLost();
          return;
        }
        if (reply.data.contract !== 'companion-v1' || planningBasis(reply.data) !== basis) {
          setDetail(null);
          setError('Inventory changed while opening this part. Refresh the list and reopen it.');
          return;
        }
        setDetail(reply.data);
        setError('');
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setDetail(null);
          setError('Part details could not be loaded.');
        }
      });
    return () => abort.abort();
  }, [part.partno, online, basis, role, instance, actor, onAccessLost]);
  useEffect(() => {
    if (!showUsage || !online) return;
    const abort = new AbortController();
    void readWhereUsed({
      headers,
      body: { part_number: part.partno, limit: 500 },
      signal: abort.signal,
    })
      .then((reply) => {
        if (abort.signal.aborted) return;
        if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
          onAccessLost();
          return;
        }
        if (
          reply.data &&
          (!sameContext(reply.data.context, { instance_id: instance, actor_sid: actor }) ||
            reply.data.role !== role)
        ) {
          onAccessLost();
          return;
        }
        if (
          !reply.data ||
          reply.response?.status !== 200 ||
          reply.data.generation_id !== generation ||
          reply.data.policy_revision !== revision
        ) {
          setUsage(null);
          setUsageError(
            'Where-used results could not be loaded for this view. Refresh and reopen the part.',
          );
          return;
        }
        setUsage(reply.data);
        setUsageError('');
      })
      .catch(() => {
        if (!abort.signal.aborted) setUsageError('Where-used results could not be loaded.');
      });
    return () => abort.abort();
  }, [part.partno, showUsage, online, generation, revision, role, instance, actor, onAccessLost]);
  const result = detail && planningBasis(detail) === basis ? detail.result : null;
  const targets = result?.stock_targets;
  const legacyMinimum =
    !targets &&
    result?.evidence.demands.find(
      (row) => row.kind === 'minimum_stock' && row.demand_id === row.planning_demand_id,
    )?.quantity;
  return (
    <aside
      className="inventory-detail-drawer shrink-0 overflow-y-auto border-l border-surface-3 bg-surface-1 p-4"
      ref={panelRef}
      aria-label="Part details"
    >
      <div className="inventory-detail-heading flex items-start justify-between gap-2">
        <h2 className="font-semibold break-words">{part.partno}</h2>
        <button onClick={onClose} aria-label="Close part details" className="p-1">
          <X size={18} />
        </button>
      </div>
      <p className="mt-1 text-sm text-steel">{part.descript}</p>
      <div className="mt-2">
        <PartTypeAssignmentBadge
          partNumber={part.partno}
          typeName={part.parttype}
          onEdit={onEdit}
        />
      </div>
      <div className="inventory-detail-actions">
        <button
          type="button"
          className="settings-button"
          disabled={!online}
          onClick={onOpenBom}
          aria-label={'Open BOM for ' + part.partno}
        >
          <GitBranch size={16} aria-hidden="true" /> Open BOM
        </button>
        {openQuote && buyer && (
          <button
            type="button"
            className="settings-button"
            disabled={!online}
            onClick={() => openQuote({ part: part.partno })}
            aria-label={`Request quote for ${part.partno}`}
          >
            <FileText size={16} aria-hidden="true" /> Request quote
          </button>
        )}
      </div>
      <div className="inventory-detail-tabs" role="tablist" aria-label="Part information">
        {detailTabs.map((name, index) => (
          <button
            key={name}
            ref={(node) => {
              tabButtons.current[index] = node;
            }}
            type="button"
            role="tab"
            id={`${tabId}-tab-${name}`}
            aria-controls={`${tabId}-panel-${name}`}
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            onClick={() => onTabChange(name)}
            onKeyDown={(event) => moveTab(event, index)}
          >
            {name}
          </button>
        ))}
      </div>
      <section
        role="tabpanel"
        id={`${tabId}-panel-Inventory`}
        aria-labelledby={`${tabId}-tab-Inventory`}
        hidden={tab !== 'Inventory'}
        tabIndex={0}
      >
        <button className="inventory-detail-link" onClick={onFindDrawings}>
          <Files size={15} aria-hidden="true" />
          Find drawings for {part.partno}
        </button>
        {active && online && tab === 'Inventory' && <InventoryLinks part={part.partno} />}
        {onEdit && (
          <button className="inventory-detail-link" onClick={onEdit}>
            <Settings2 size={15} aria-hidden="true" />
            Edit shared policy
          </button>
        )}
        {!online && <p className="mt-2 text-xs text-warning">Offline · last received details</p>}
        {error && (
          <p role="alert" className="mt-3 text-sm text-warning">
            {error}
          </p>
        )}
        {!result && !error && (
          <p className="mt-3 text-sm text-steel">
            {online ? 'Loading part details…' : 'Reconnect to load this part.'}
          </p>
        )}
        {result && (
          <>
            <dl className="inventory-detail-quantities">
              {(
                [
                  ['Demand', result.system_demand],
                  ['Eligible stock', result.on_hand],
                  ['Open purchases', result.open_purchase_supply],
                  ['Allocated supply', result.allocated_supply],
                  ['Inventory deficit', result.inventory_deficit],
                  ['Shelf minimum', targets?.minimum],
                  ['Shelf maximum', targets?.maximum],
                  ['Shortage to minimum', targets?.shortage_to_minimum],
                  ['To Make', targets?.replenishment_quantity ?? result.net_needed, 'needed'],
                ] as const
              ).map(
                ([label, amount, kind]) =>
                  amount != null && (
                    <div key={label} {...quantityAttributes(amount, kind)}>
                      <dt className="text-xs text-steel">{label}</dt>
                      <dd>
                        <QuantityCell value={amount} label={label} variant="panel" />
                      </dd>
                    </div>
                  ),
              )}
            </dl>
            <StockTargetWarning targets={targets} />
            {typeof legacyMinimum === 'number' && legacyMinimum > 0 && (
              <p className="mt-3 text-xs text-steel">
                Demand includes a minimum stock target of {legacyMinimum}.
              </p>
            )}
            <PurchaseTimingNotice supply={result.evidence.supply} />
            <StockTimelinePanel part={part.partno} detail={result} />
            <CountReviewPanel
              key={JSON.stringify([instance, actor, role, part.partno, basis, buyer])}
              query={{
                expected_context: view.context,
                part_number: part.partno.trim().toUpperCase(),
                generation_id: generation,
                policy_revision: revision,
              }}
              online={online && active}
              buyer={canTrace}
              onAccessLost={onAccessLost}
            />
            <p className="mt-3 text-xs text-steel">
              Lead time: {part.lead_days} days ({part.lead_source?.replaceAll('_', ' ')}).
            </p>
          </>
        )}
        <button
          className="inventory-detail-link mt-4 disabled:opacity-50"
          disabled={!online && !usage}
          onClick={() => onShowUsage(!showUsage)}
          aria-expanded={showUsage}
        >
          <ChevronDown size={15} aria-hidden="true" />
          Where this part is used
        </button>
        {showUsage && (
          <div className="mt-2 text-sm">
            {usageError ? (
              <p role="alert" className="text-warning">
                {usageError}
              </p>
            ) : usage ? (
              <>
                {canTrace && online && active && (
                  <LotTracePanel
                    key={JSON.stringify([part.partno, basis])}
                    part={part.partno}
                    view={view}
                    usage={usage.result}
                    onAccessLost={onAccessLost}
                  />
                )}
                <h3 className="my-2 font-semibold">Design parents</h3>
                {usage.result.items.length ? (
                  <ul className="space-y-2">
                    {usage.result.items.map((row) => (
                      <li key={row.part_number}>
                        <PartNumberLink partNumber={row.part_number} />
                        <p className="text-steel">{row.description}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-steel">No parent assemblies found.</p>
                )}
                {usage.result.total > usage.result.items.length && (
                  <p className="mt-2 text-xs text-steel">
                    Showing {usage.result.items.length} of {usage.result.total} assemblies.
                  </p>
                )}
              </>
            ) : (
              <p className="text-steel">Loading parent assemblies…</p>
            )}
          </div>
        )}
      </section>
      <section
        role="tabpanel"
        id={`${tabId}-panel-Pricing`}
        aria-labelledby={`${tabId}-tab-Pricing`}
        hidden={tab !== 'Pricing'}
        tabIndex={0}
      >
        {tab === 'Pricing' &&
          active &&
          (online ? (
            <InventorySupplierPricing part={part.partno} view={view} onAccessLost={onAccessLost} />
          ) : (
            <p role="status" className="mt-3 text-sm text-steel">
              Reconnect to the Companion service to view supplier pricing.
            </p>
          ))}
      </section>
      {buyer && orderNavigation && (
        <section
          role="tabpanel"
          id={`${tabId}-panel-Purchasing`}
          aria-labelledby={`${tabId}-tab-Purchasing`}
          hidden={tab !== 'Purchasing'}
          tabIndex={0}
        >
          {tab === 'Purchasing' &&
            active &&
            (online ? (
              <InventoryPurchasing
                key={part.partno + '-' + view.generation_id}
                part={part.partno}
                view={view}
                onAccessLost={onAccessLost}
                onPricing={() => onTabChange('Pricing')}
              />
            ) : (
              <p role="status" className="mt-3 text-sm text-steel">
                Reconnect to see purchasing activity.
              </p>
            ))}
        </section>
      )}
    </aside>
  );
}
