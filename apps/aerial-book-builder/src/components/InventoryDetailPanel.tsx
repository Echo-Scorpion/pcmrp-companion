import { useState, useEffect } from 'react';
import { ArrowLeft, ChevronDown, Info } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Loading } from './Loading';
import { sidecarCall } from '../hooks/useSidecar';
import { TypeBadgeEditor } from './TypeBadgeEditor';
import { LeadTimeCell } from './LeadTimeCell';
import { QuantityCell } from './QuantityCell';
import { PurchaseTimingNotice } from './PurchaseTimingNotice';
import { TicketType } from '../types';
import type {
  PartType,
  BomNode,
  InventoryChange,
  OverrideHistoryEntry,
  InventoryPlanningResponse,
} from '../types';

interface WhereUsedEntry {
  part_number: string;
  description: string;
}

interface AerialUsage {
  aerial_id: string;
  model: string;
  qty_required: number;
}

interface InventoryDetailPanelProps {
  partNumber: string;
  description: string;
  currentType: string;
  onHand: number;
  area2qty: number;
  onOrder: number;
  partTypes: PartType[];
  onOverride: (partNumber: string, newType: string) => void;
  onClose: () => void;
  leadDays?: number;
  leadSource?: string;
  onLeadTimeChange?: (partNumber: string, days: number) => void;
  onLeadTimeReset?: (partNumber: string) => void;
}

export function InventoryDetailPanel({
  partNumber,
  description,
  currentType,
  onHand,
  area2qty,
  onOrder,
  partTypes,
  onOverride,
  onClose,
  leadDays,
  leadSource,
  onLeadTimeChange,
  onLeadTimeReset,
}: InventoryDetailPanelProps) {
  const [demand, setDemand] = useState<InventoryPlanningResponse | null>(null);
  const [whereUsed, setWhereUsed] = useState<WhereUsedEntry[] | null>(null);
  const [demandError, setDemandError] = useState('');
  const [whereUsedError, setWhereUsedError] = useState('');
  const [bomOpen, setBomOpen] = useState(false);
  const [bomChildren, setBomChildren] = useState<BomNode[] | null>(null);
  const [bomLoading, setBomLoading] = useState(false);
  const [bomError, setBomError] = useState('');
  const [whereUsedOpen, setWhereUsedOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<InventoryChange[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const navigate = useNavigate();
  const [usedInOpen, setUsedInOpen] = useState(false);
  const [usedInAerials, setUsedInAerials] = useState<AerialUsage[] | null>(null);
  const [usedInLoading, setUsedInLoading] = useState(false);
  const [usedInError, setUsedInError] = useState('');
  const [overrideHistOpen, setOverrideHistOpen] = useState(false);
  const [overrideHist, setOverrideHist] = useState<OverrideHistoryEntry[] | null>(null);
  const [overrideHistLoading, setOverrideHistLoading] = useState(false);
  const [overrideHistError, setOverrideHistError] = useState('');
  const [overrideHistShowAll, setOverrideHistShowAll] = useState(false);

  const isRawMaterial = currentType.toUpperCase() === TicketType.PURCHASED;

  useEffect(() => {
    let cancelled = false;

    async function fetchDemand() {
      try {
        const result = await sidecarCall<InventoryPlanningResponse>('get_inventory_part_planning', {
          part_number: partNumber,
        });
        if (!cancelled) setDemand(result);
      } catch (e) {
        if (!cancelled) setDemandError(String(e));
      }
    }

    async function fetchWhereUsed() {
      try {
        const result = await sidecarCall<WhereUsedEntry[]>('get_where_used', {
          part_number: partNumber,
        });
        if (!cancelled) setWhereUsed(result);
      } catch (e) {
        if (!cancelled) setWhereUsedError(String(e));
      }
    }

    fetchDemand();
    fetchWhereUsed();
    return () => {
      cancelled = true;
    };
  }, [partNumber]);

  // Fetch BOM children when section is opened (skip for raw materials)
  useEffect(() => {
    if (!bomOpen || bomChildren !== null || isRawMaterial) return;
    let cancelled = false;
    async function fetchBom() {
      setBomLoading(true);
      setBomError('');
      try {
        const result = await sidecarCall<BomNode[][]>('explode_bom', { aerials: [partNumber] });
        if (!cancelled) {
          const flat = (result ?? []).flat();
          // Show only direct children (level 1)
          setBomChildren(flat.filter((n: BomNode) => n.level === 0));
        }
      } catch (e) {
        if (!cancelled) setBomError(String(e));
      }
      if (!cancelled) setBomLoading(false);
    }
    fetchBom();
    return () => {
      cancelled = true;
    };
  }, [bomOpen, bomChildren, partNumber, isRawMaterial]);

  // Fetch inventory history when section is opened (cache like BOM/WhereUsed)
  useEffect(() => {
    if (!historyOpen || history !== null) return;
    let cancelled = false;
    async function fetchHistory() {
      setHistoryLoading(true);
      setHistoryError('');
      try {
        const result = await sidecarCall<InventoryChange[]>('get_inventory_history', {
          part_number: partNumber,
        });
        if (!cancelled) setHistory(result);
      } catch (e) {
        if (!cancelled) setHistoryError(String(e));
      }
      if (!cancelled) setHistoryLoading(false);
    }
    fetchHistory();
    return () => {
      cancelled = true;
    };
  }, [historyOpen, history, partNumber]);

  // Fetch "Used In (Aerials)" when section is opened
  useEffect(() => {
    if (!usedInOpen || usedInAerials !== null) return;
    let cancelled = false;
    async function fetchUsedIn() {
      setUsedInLoading(true);
      setUsedInError('');
      try {
        const result = await sidecarCall<AerialUsage[]>('get_aerials_using_part', {
          part_number: partNumber,
        });
        if (!cancelled) setUsedInAerials(result);
      } catch (e) {
        if (!cancelled) setUsedInError(String(e));
      }
      if (!cancelled) setUsedInLoading(false);
    }
    fetchUsedIn();
    return () => {
      cancelled = true;
    };
  }, [usedInOpen, usedInAerials, partNumber]);

  // Fetch override history when section is opened
  useEffect(() => {
    if (!overrideHistOpen || overrideHist !== null) return;
    let cancelled = false;
    const limit = overrideHistShowAll ? 0 : 10;
    async function fetchOverrideHistory() {
      setOverrideHistLoading(true);
      setOverrideHistError('');
      try {
        const result = await sidecarCall<OverrideHistoryEntry[]>('get_override_history', {
          part_number: partNumber,
          limit,
        });
        if (!cancelled) setOverrideHist(result);
      } catch (e) {
        if (!cancelled) setOverrideHistError(String(e));
      }
      if (!cancelled) setOverrideHistLoading(false);
    }
    fetchOverrideHistory();
    return () => {
      cancelled = true;
    };
  }, [overrideHistOpen, overrideHist, partNumber, overrideHistShowAll]);

  // Close on Escape
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const totalOnHand = onHand + area2qty;
  return (
    <div className="flex h-full flex-col bg-surface-1">
      {/* Header */}
      <div className="flex items-start gap-3 border-b border-surface-3 px-4 py-3">
        <button
          onClick={onClose}
          className="mt-0.5 p-1 text-steel hover:text-lift cursor-pointer rounded
                     hover:bg-surface-3 transition-colors duration-150"
          aria-label="Close detail panel"
          title="Close detail panel and return to parts list"
        >
          <ArrowLeft size={18} />
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-lift tracking-wide">{partNumber}</h2>
            <TypeBadgeEditor
              partNumber={partNumber}
              currentType={currentType}
              partTypes={partTypes}
              onOverride={onOverride}
            />
          </div>
          <p className="text-xs text-steel mt-0.5 truncate">{description}</p>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {/* Inventory card */}
        <div className="rounded-lg border border-surface-3 bg-surface-2 p-4">
          <h3 className="text-xs font-semibold text-steel uppercase tracking-wide mb-3">
            Inventory
          </h3>
          <div className="grid grid-cols-2 gap-4 mb-3">
            <div>
              <p className="text-[10px] text-steel uppercase tracking-wide">Stores</p>
              <div className="mt-1">
                <QuantityCell value={onHand} label="Stores" variant="panel" />
              </div>
            </div>
            <div>
              <p className="text-[10px] text-steel uppercase tracking-wide">Paint</p>
              <div className="mt-1">
                <QuantityCell value={area2qty} label="Paint" variant="panel" />
              </div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-4 pt-3 border-t border-surface-3">
            <Stat label="Total On Hand" value={totalOnHand} />
            <div>
              <p className="text-[10px] text-steel uppercase tracking-wide">On Order</p>
              <div className="mt-1">
                <QuantityCell value={onOrder} label="On Order" variant="panel" />
              </div>
            </div>
            <Stat label="Planning Eligible" value={demand?.on_hand ?? totalOnHand} highlight />
          </div>
        </div>

        {/* System Demand card */}
        <div className="rounded-lg border border-surface-3 bg-surface-2 p-4">
          <h3 className="text-xs font-semibold text-steel uppercase tracking-wide mb-3">
            System Demand
          </h3>
          {demandError ? (
            <p className="text-xs text-error">
              Canonical planning is unavailable. Refresh data or check diagnostics. {demandError}
            </p>
          ) : demand === null ? (
            <div className="flex items-center gap-2 text-xs text-steel">
              <Loading size="sm" />
              Loading demand...
            </div>
          ) : (
            <>
              {(demand.freshness.is_stale || demand.freshness.offline) && (
                <p className="mb-3 rounded bg-warning/10 px-2 py-1.5 text-xs text-warning">
                  Planning uses {demand.freshness.offline ? 'offline' : 'stale'} snapshot data
                  {demand.freshness.last_load ? ` from ${demand.freshness.last_load}` : ''}.
                </p>
              )}
              <div className="grid grid-cols-3 gap-4">
                <Stat label="Total Demand" value={demand.system_demand} />
                {demand.inventory_deficit > 0 && (
                  <Stat label="Inventory Deficit" value={demand.inventory_deficit} warn />
                )}
                <Stat label="Allocated Supply" value={demand.allocated_supply} />
                <Stat label="Open PO Supply" value={demand.open_purchase_supply} />
                <Stat label="Planning Available" value={demand.effective_available} highlight />
                <Stat label="To Make" value={demand.net_needed} warn={demand.net_needed > 0} />
                <div>
                  <p className="text-[10px] text-steel uppercase tracking-wide">Policy</p>
                  <p className="mt-1 truncate text-xs text-lift" title={demand.policy_version}>
                    {demand.policy_version}
                  </p>
                </div>
              </div>
              <PurchaseTimingNotice supply={demand.evidence.supply} />
            </>
          )}
        </div>

        {/* Lead Time card */}
        <div className="rounded-lg border border-surface-3 bg-surface-2 p-4">
          <h3 className="text-xs font-semibold text-steel uppercase tracking-wide mb-3">
            Lead Time
          </h3>
          <div className="flex items-center gap-4">
            <div>
              <p className="text-[10px] text-steel uppercase tracking-wide">Effective</p>
              <div className="mt-1">
                <LeadTimeCell
                  value={leadDays ?? 5}
                  defaultValue={5}
                  source={
                    leadSource === 'override'
                      ? 'manual'
                      : leadSource === 'pcmrp'
                        ? 'pcmrp'
                        : leadSource === 'type_default'
                          ? 'category_default'
                          : null
                  }
                  onSave={(days) => onLeadTimeChange?.(partNumber, days)}
                />
              </div>
            </div>
            <div>
              <p className="text-[10px] text-steel uppercase tracking-wide">Source</p>
              <p className="text-sm text-lift mt-1">
                {leadSource === 'override'
                  ? 'Manual Override'
                  : leadSource === 'pcmrp'
                    ? 'PCMRP'
                    : leadSource === 'type_default'
                      ? 'Type Default'
                      : 'Global Default'}
              </p>
            </div>
            {leadSource === 'override' && onLeadTimeReset && (
              <button
                onClick={() => onLeadTimeReset(partNumber)}
                className="ml-auto text-xs text-off hover:text-warning cursor-pointer transition-colors"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* BOM (Children) — collapsible */}
        <div className="rounded-lg border border-surface-3 bg-surface-2">
          <button
            onClick={() => setBomOpen((v) => !v)}
            className="flex items-center justify-between w-full px-4 py-3 cursor-pointer hover:bg-surface-3 transition-colors rounded-t-lg"
          >
            <h3 className="text-xs font-semibold text-steel uppercase tracking-wide">
              BOM Children{bomChildren !== null ? ` (${bomChildren.length})` : ''}
            </h3>
            <ChevronDown
              size={14}
              className={`text-steel transition-transform duration-200 ${bomOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {bomOpen && (
            <div className="px-4 pb-3">
              {isRawMaterial ? (
                <div className="flex items-center gap-2 text-xs text-steel/60">
                  <Info size={14} />
                  Raw material — no BOM available
                </div>
              ) : bomError ? (
                <p className="text-xs text-error">{bomError}</p>
              ) : bomLoading ? (
                <div className="flex items-center gap-2 text-xs text-steel">
                  <Loading size="sm" />
                  Loading BOM...
                </div>
              ) : bomChildren !== null && bomChildren.length === 0 ? (
                <p className="text-xs text-steel/60">No child components found.</p>
              ) : bomChildren !== null ? (
                <div className="flex flex-col gap-1">
                  {bomChildren.map((node) => (
                    <div
                      key={node.part_number}
                      className="flex items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-surface-3"
                    >
                      <span className="font-medium text-lift tabular-nums">{node.part_number}</span>
                      <span className="text-steel truncate flex-1">{node.description}</span>
                      <span className="text-off tabular-nums shrink-0">x{node.qty_per}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Where Used — collapsible */}
        <div className="rounded-lg border border-surface-3 bg-surface-2">
          <button
            onClick={() => setWhereUsedOpen((v) => !v)}
            className="flex items-center justify-between w-full px-4 py-3 cursor-pointer hover:bg-surface-3 transition-colors rounded-t-lg"
          >
            <h3 className="text-xs font-semibold text-steel uppercase tracking-wide">
              Where Used{whereUsed !== null ? ` (${whereUsed.length})` : ''}
            </h3>
            <ChevronDown
              size={14}
              className={`text-steel transition-transform duration-200 ${whereUsedOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {whereUsedOpen && (
            <div className="px-4 pb-3">
              {whereUsedError ? (
                <p className="text-xs text-error">{whereUsedError}</p>
              ) : whereUsed === null ? (
                <div className="flex items-center gap-2 text-xs text-steel">
                  <Loading size="sm" />
                  Loading where-used...
                </div>
              ) : whereUsed.length === 0 ? (
                <p className="text-xs text-steel/60">Not used in any parent assemblies.</p>
              ) : (
                <div className="flex flex-col gap-1">
                  {whereUsed.map((entry) => (
                    <div
                      key={entry.part_number}
                      className="flex items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-surface-3"
                    >
                      <span className="font-medium text-lift tabular-nums">
                        {entry.part_number}
                      </span>
                      <span className="text-steel truncate">{entry.description}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Used In (Aerials) — collapsible */}
        <div className="rounded-lg border border-surface-3 bg-surface-2">
          <button
            onClick={() => setUsedInOpen((v) => !v)}
            className="flex items-center justify-between w-full px-4 py-3 cursor-pointer hover:bg-surface-3 transition-colors rounded-t-lg"
          >
            <h3 className="text-xs font-semibold text-steel uppercase tracking-wide">
              Used In (Aerials){usedInAerials !== null ? ` (${usedInAerials.length})` : ''}
            </h3>
            <ChevronDown
              size={14}
              className={`text-steel transition-transform duration-200 ${usedInOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {usedInOpen && (
            <div className="px-4 pb-3">
              {usedInError ? (
                <p className="text-xs text-error">{usedInError}</p>
              ) : usedInLoading ? (
                <div className="flex items-center gap-2 text-xs text-steel">
                  <Loading size="sm" />
                  Loading aerials...
                </div>
              ) : usedInAerials !== null && usedInAerials.length === 0 ? (
                <p className="text-xs text-steel/60">Not used in any aerials.</p>
              ) : usedInAerials !== null ? (
                <div className="flex flex-col gap-1">
                  {usedInAerials.map((a) => (
                    <div
                      key={a.aerial_id}
                      className="flex items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-surface-3 cursor-pointer"
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        navigate(`/production/books?aerial=${encodeURIComponent(a.aerial_id)}`)
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          navigate(`/production/books?aerial=${encodeURIComponent(a.aerial_id)}`);
                        }
                      }}
                      title={`Open ${a.aerial_id} in Book Builder`}
                    >
                      <span className="font-medium text-sky hover:underline tabular-nums">
                        {a.aerial_id}
                      </span>
                      <span className="text-steel truncate flex-1">{a.model}</span>
                      <span className="text-off tabular-nums shrink-0">x{a.qty_required}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Override History — collapsible */}
        <div className="rounded-lg border border-surface-3 bg-surface-2">
          <button
            onClick={() => setOverrideHistOpen((v) => !v)}
            className="flex items-center justify-between w-full px-4 py-3 cursor-pointer hover:bg-surface-3 transition-colors rounded-t-lg"
          >
            <h3 className="text-xs font-semibold text-steel uppercase tracking-wide">
              Override History
              {overrideHist !== null && overrideHist.length > 0 ? ` (${overrideHist.length})` : ''}
            </h3>
            <ChevronDown
              size={14}
              className={`text-steel transition-transform duration-200 ${overrideHistOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {overrideHistOpen && (
            <div className="px-4 pb-3">
              {overrideHistLoading && <p className="text-xs text-steel">Loading...</p>}
              {overrideHistError && <p className="text-xs text-error">{overrideHistError}</p>}
              {!overrideHistLoading &&
                !overrideHistError &&
                overrideHist !== null &&
                overrideHist.length === 0 && (
                  <p className="text-xs text-steel/60">No type overrides recorded for this part.</p>
                )}
              {overrideHist !== null && overrideHist.length > 0 && (
                <div className="max-h-48 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-steel uppercase tracking-wide">
                        <th className="text-left py-1">Time</th>
                        <th className="text-left py-1">Old Type</th>
                        <th className="text-left py-1">New Type</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overrideHist.map((h) => (
                        <tr key={h.id} className="border-t border-surface-3">
                          <td className="py-1 text-steel">
                            {new Date(h.timestamp).toLocaleString()}
                          </td>
                          <td className="py-1 text-off">{h.old_type ?? '\u2014'}</td>
                          <td className="py-1 text-lift font-medium">{h.new_type}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!overrideHistShowAll && overrideHist.length >= 10 && (
                    <button
                      onClick={() => {
                        setOverrideHistShowAll(true);
                        setOverrideHist(null);
                      }}
                      className="mt-2 text-xs text-sky hover:underline cursor-pointer"
                    >
                      View All
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Inventory History — collapsible */}
        <div className="rounded-lg border border-surface-3 bg-surface-2">
          <button
            onClick={() => setHistoryOpen((v) => !v)}
            className="flex items-center justify-between w-full px-4 py-3 cursor-pointer hover:bg-surface-3 transition-colors rounded-t-lg"
          >
            <h3 className="text-xs font-semibold text-steel uppercase tracking-wide">
              Inventory History
              {history !== null && history.length > 0 ? ` (${history.length})` : ''}
            </h3>
            <ChevronDown
              size={14}
              className={`text-steel transition-transform duration-200 ${historyOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {historyOpen && (
            <div className="px-4 pb-3">
              {historyLoading && <p className="text-xs text-steel">Loading...</p>}
              {historyError && <p className="text-xs text-error">{historyError}</p>}
              {!historyLoading && !historyError && history !== null && history.length === 0 && (
                <p className="text-xs text-steel/60">
                  No inventory changes recorded for this part.
                </p>
              )}
              {history !== null && history.length > 0 && (
                <div className="max-h-48 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-steel uppercase tracking-wide">
                        <th className="text-left py-1">Time</th>
                        <th className="text-left py-1">Field</th>
                        <th className="text-right py-1">Old</th>
                        <th className="text-right py-1">New</th>
                        <th className="text-right py-1">Delta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((h) => (
                        <tr key={h.id} className="border-t border-surface-3">
                          <td className="py-1 text-steel">
                            {new Date(h.snapshot_time).toLocaleString()}
                          </td>
                          <td className="py-1 text-lift">{h.field}</td>
                          <td className="py-1 text-right tabular-nums">{h.old_value}</td>
                          <td className="py-1 text-right tabular-nums">{h.new_value}</td>
                          <td
                            className={`py-1 text-right tabular-nums ${h.delta > 0 ? 'text-success' : h.delta < 0 ? 'text-error' : 'text-steel'}`}
                          >
                            {h.delta > 0 ? '+' : ''}
                            {h.delta}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Stat Cell ───────────────────────────────────────────────────────────────

function Stat({
  label,
  value,
  highlight,
  warn,
}: {
  label: string;
  value: number;
  highlight?: boolean;
  warn?: boolean;
}) {
  let valueClass = 'text-lift';
  if (warn) valueClass = 'text-warning';
  else if (highlight) valueClass = 'text-sky';

  return (
    <div>
      <p className="text-[10px] text-steel uppercase tracking-wide">{label}</p>
      <p className={`text-lg font-semibold tabular-nums ${valueClass}`}>{value}</p>
    </div>
  );
}
