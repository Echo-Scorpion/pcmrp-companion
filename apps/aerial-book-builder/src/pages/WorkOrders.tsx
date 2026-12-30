import { compileSearch } from '../lib/search';
import { useState, useEffect, useCallback, useRef, useMemo, useId } from 'react';
import { ChevronDown, ChevronRight, Search, X, Wrench, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { PreflightWarning } from '../components/PreflightWarning';
import { useDrawingPreflight, type DocumentAction } from '../hooks/useDrawingPreflight';
import { PageHeader } from '../components/PageHeader';
import { PrintActions } from '../components/PrintActions';
import { PrintSettingsPopover } from '../components/PrintSettingsPopover';
import { sidecarCall } from '../hooks/useSidecar';
import { useToast } from '../hooks/useToast';
import { usePrintSettings } from '../hooks/usePrintSettings';
import { usePrintRequestIdentity } from '../hooks/usePrintRequestIdentity';
import { usePartTypes } from '../hooks/usePartTypes';
import { useCurrentUser } from '../hooks/useCurrentUser';
import type { BomNode, IndividualWorkOrderDeliveryResult, PreflightResult } from '../types';

interface AssemblySearchResult {
  partno: string;
  descript: string;
  part_assy: string;
  parttype: string;
  onhand: number;
}

interface AdHocWorkOrderItem {
  id: string;
  part_number: string;
  description: string;
  qty: number;
}

const WO_GRID_TEMPLATE = 'minmax(120px,1fr) minmax(220px,2fr) 90px 150px 40px';

function normalizePart(partNumber: string): string {
  return partNumber.trim().toUpperCase();
}

function isAssemblyComponent(node: BomNode): boolean {
  return (node.part_assy || '').toUpperCase() === 'A';
}

function scaledComponentQty(node: BomNode, parentQty: number): number {
  const raw = node.qty_required * parentQty;
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.max(1, Math.ceil(raw));
}

export function WorkOrders() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const printSettings = usePrintSettings('work_order');
  const { partTypes } = usePartTypes();
  const { currentUser } = useCurrentUser();
  const pageId = useId();

  // In-memory ad hoc list only. This page intentionally does not write queue state.
  const [items, setItems] = useState<AdHocWorkOrderItem[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [allAssemblies, setAllAssemblies] = useState<AssemblySearchResult[]>([]);
  const [loadingAssemblies, setLoadingAssemblies] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const results = await sidecarCall<AssemblySearchResult[]>('search_assemblies', {
          query: '',
          limit: 0,
        });
        if (!cancelled) setAllAssemblies(results);
      } catch {
        // silent
      }
      if (!cancelled) setLoadingAssemblies(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [expandedPart, setExpandedPart] = useState<string | null>(null);
  const [addQty, setAddQty] = useState(1);
  const qtyInputRef = useRef<HTMLInputElement>(null);
  const sidebarScrollRef = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState(false);
  const { get: printRequestIdentity, find: unresolvedPrintRequest } = usePrintRequestIdentity();

  const [expandedBomRows, setExpandedBomRows] = useState<Record<string, boolean>>({});
  const [bomChildrenByPart, setBomChildrenByPart] = useState<Record<string, BomNode[]>>({});
  const [bomLoadingByPart, setBomLoadingByPart] = useState<Record<string, boolean>>({});
  const [bomErrorByPart, setBomErrorByPart] = useState<Record<string, string>>({});

  const selectedPartNumbers = useMemo(
    () => new Set(items.map((item) => normalizePart(item.part_number))),
    [items],
  );

  useEffect(() => {
    setExpandedBomRows((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      const validIds = new Set(items.map((item) => item.id));
      for (const [id, isOpen] of Object.entries(prev)) {
        if (validIds.has(id)) {
          next[id] = isOpen;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [items]);

  const filteredAssemblies = useMemo(() => {
    let filtered = allAssemblies;

    if (typeFilter) {
      const tf = typeFilter.toUpperCase();
      filtered = filtered.filter((a) => (a.parttype || '').toUpperCase() === tf);
    }

    const q = searchQuery.trim();
    if (!q) return filtered;

    const matches = compileSearch(q);
    return filtered.filter((row) => matches(row.partno, row.descript));
  }, [allAssemblies, searchQuery, typeFilter]);

  const sidebarVirtualizer = useVirtualizer({
    count: filteredAssemblies.length,
    getScrollElement: () => sidebarScrollRef.current,
    estimateSize: () => 56,
    overscan: 10,
  });

  useEffect(() => {
    if (expandedPart && qtyInputRef.current) {
      qtyInputRef.current.focus();
      qtyInputRef.current.select();
    }
  }, [expandedPart]);

  const addToList = useCallback(
    (partNumber: string, description: string, qty: number) => {
      const normalized = normalizePart(partNumber);
      setItems((prev) => {
        const idx = prev.findIndex((i) => i.id === normalized);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { ...next[idx], qty: next[idx].qty + qty };
          return next;
        }
        return [
          ...prev,
          {
            id: normalized,
            part_number: partNumber,
            description: description || '',
            qty,
          },
        ];
      });
      setExpandedPart(null);
      setAddQty(1);
      addToast({ type: 'success', message: `Added ${partNumber} (qty: ${qty})` });
    },
    [addToast],
  );

  const removeFromList = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const updateQty = useCallback((id: string, newQty: number) => {
    if (newQty < 1) return;
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, qty: newQty } : item)));
  }, []);

  const clearList = useCallback(() => {
    setItems([]);
  }, []);

  const loadDirectComponents = useCallback(async (partNumber: string) => {
    if (!partNumber) return;

    setBomLoadingByPart((prev) => ({ ...prev, [partNumber]: true }));
    setBomErrorByPart((prev) => ({ ...prev, [partNumber]: '' }));

    try {
      const result = await sidecarCall<BomNode[][]>('explode_bom', { aerials: [partNumber] });
      const directChildren = (result ?? []).flat().filter((node) => node.level === 0);
      setBomChildrenByPart((prev) => ({ ...prev, [partNumber]: directChildren }));
    } catch (err) {
      setBomChildrenByPart((prev) => ({ ...prev, [partNumber]: [] }));
      setBomErrorByPart((prev) => ({
        ...prev,
        [partNumber]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setBomLoadingByPart((prev) => ({ ...prev, [partNumber]: false }));
    }
  }, []);

  const toggleBomRow = useCallback(
    (item: AdHocWorkOrderItem) => {
      const nextOpen = !expandedBomRows[item.id];
      setExpandedBomRows((prev) => ({ ...prev, [item.id]: nextOpen }));
      if (nextOpen && !bomChildrenByPart[item.part_number] && !bomLoadingByPart[item.part_number]) {
        void loadDirectComponents(item.part_number);
      }
    },
    [bomChildrenByPart, bomLoadingByPart, expandedBomRows, loadDirectComponents],
  );

  const queueComponentWorkOrder = useCallback(
    (parentItem: AdHocWorkOrderItem, component: BomNode) => {
      if (!isAssemblyComponent(component)) return;
      const qty = scaledComponentQty(component, parentItem.qty);
      addToList(component.part_number, component.description, qty);
    },
    [addToList],
  );

  const packetItems = useMemo(
    () =>
      items
        .map((item) => ({
          part_number: item.part_number,
          qty: item.qty,
        }))
        .filter((item) => item.part_number.trim().length > 0),
    [items],
  );

  const deliveryRequest = useMemo(
    () => ({
      items: packetItems,
      printer_name: printSettings.printerName,
      copies: printSettings.copies ?? 1,
      staple_position: printSettings.staplePosition ?? 'None',
      staple: printSettings.staple ?? true,
      requested_by: currentUser?.display_name ?? currentUser?.id ?? 'unknown_user',
    }),
    [packetItems, printSettings, currentUser],
  );

  const deliverPacket = useCallback(
    async (
      deliveryMode: 'pdf' | 'print',
      reviewed: PreflightResult,
      idempotencyKey?: string,
    ): Promise<IndividualWorkOrderDeliveryResult> => {
      const request = {
        ...deliveryRequest,
        delivery_mode: deliveryMode,
      };
      const identity = deliveryMode === 'print' ? printRequestIdentity(request, reviewed) : null;
      const accepted = identity?.reviewed ?? reviewed;
      const result = await sidecarCall<IndividualWorkOrderDeliveryResult>(
        'deliver_individual_work_orders',
        {
          ...request,
          preparation_id: accepted.preparation_id,
          accepted_warning_ids: accepted.warning_ids ?? [],
          idempotency_key: identity?.idempotencyKey ?? idempotencyKey,
        },
      );
      if (
        (result.status === 'failed' || result.status === 'partial') &&
        result.regenerate_allowed === true
      )
        identity?.forget();
      if (
        result.status === 'failed' ||
        result.status === 'partial' ||
        result.status === 'pending' ||
        result.status === 'running'
      ) {
        return result;
      }
      if (!('packets' in result)) return result;
      if (result.skipped && result.skipped.length > 0) {
        const sample = result.skipped
          .slice(0, 3)
          .map((entry) => `${entry.part_number}${entry.reason ? ` (${entry.reason})` : ''}`)
          .join(', ');
        addToast({
          type: 'info',
          message: `Some parts were skipped: ${sample}${result.skipped.length > 3 ? ', ...' : ''}`,
        });
      }
      if (!result.merged_path || result.packets.length === 0) {
        const skipReason =
          result.skipped && result.skipped.length > 0
            ? ` Skipped: ${result.skipped.map((entry) => `${entry.part_number} (${entry.reason})`).join(', ')}.`
            : '';
        throw new Error(`No work order packet was generated for the selected parts.${skipReason}`);
      }
      identity?.forget();
      return result;
    },
    [addToast, deliveryRequest, printRequestIdentity],
  );

  const handlePrint = useCallback(
    async (reviewed: PreflightResult) => {
      if (!printSettings.printerName) {
        addToast({
          type: 'info',
          message: 'Select a printer first in Admin > Printing.',
        });
        return;
      }
      if (packetItems.length === 0) return;

      setPrinting(true);
      try {
        const result = await deliverPacket('print', reviewed);
        if (result.status === 'failed' || result.status === 'partial') {
          throw new Error(
            result.message || 'Check Print History to recover only the affected packets.',
          );
        }
        if (result.status === 'pending' || result.status === 'running') {
          throw new Error(result.message);
        }
        if (result.status !== 'submitted' && result.status !== 'completed') {
          throw new Error(result.message || 'Check Print History for this delivery.');
        }
        addToast({
          type: 'success',
          message: `Submitted ${result.print_jobs.length} Work Order packet(s). Track outcomes in Print History.`,
        });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Print failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setPrinting(false);
      }
    },
    [addToast, deliverPacket, packetItems.length, printSettings.printerName],
  );

  const handleSavePdf = useCallback(
    async (reviewed: PreflightResult) => {
      if (packetItems.length === 0) return;
      try {
        const result = await deliverPacket('pdf', reviewed, crypto.randomUUID());
        if (result.status !== 'completed') {
          throw new Error(result.message || 'Production Documents delivery failed.');
        }
        await sidecarCall('open_folder', { path: result.merged_path });
        addToast({
          type: 'success',
          message: `Generated ${result.packets.length} work order packet(s).`,
        });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Failed to generate: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [addToast, deliverPacket, packetItems.length],
  );

  const handlePreview = useCallback(
    async (reviewed: PreflightResult) => {
      if (packetItems.length === 0) return;
      try {
        const result = await deliverPacket('pdf', reviewed, crypto.randomUUID());
        if (result.status !== 'completed') {
          throw new Error(result.message || 'Production Documents delivery failed.');
        }
        await sidecarCall('open_file', { path: result.merged_path });
        addToast({ type: 'info', message: 'Opening preview...' });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Preview failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [addToast, deliverPacket, packetItems.length],
  );

  const executeDocumentAction = useCallback(
    (action: DocumentAction, reviewed: PreflightResult) => {
      if (action === 'print') void handlePrint(reviewed);
      else if (action === 'save') void handleSavePdf(reviewed);
      else void handlePreview(reviewed);
    },
    [handlePrint, handleSavePdf, handlePreview],
  );
  const preflightParams = useMemo(() => ({ items: packetItems }), [packetItems]);
  const preflight = useDrawingPreflight(preflightParams, executeDocumentAction);
  const runDocumentAction = (action: DocumentAction) => {
    const existing =
      action === 'print'
        ? unresolvedPrintRequest({ ...deliveryRequest, delivery_mode: 'print' })
        : undefined;
    if (existing?.reviewed) void handlePrint(existing.reviewed);
    else void preflight.run(action);
  };

  const handleResultClick = useCallback(
    (partno: string) => {
      if (expandedPart === partno) {
        setExpandedPart(null);
      } else {
        setExpandedPart(partno);
        setAddQty(1);
      }
    },
    [expandedPart],
  );

  const handleAdd = useCallback(
    (result: AssemblySearchResult) => {
      addToList(result.partno, result.descript, addQty);
    },
    [addToList, addQty],
  );

  const busy = printing || preflight.checking;

  return (
    <div className="flex h-full min-h-0">
      <div className="w-72 shrink-0 border-r border-surface-3 overflow-hidden flex flex-col">
        <div className="flex flex-col h-full bg-graphite">
          <div className="px-4 pt-4 pb-2">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-steel">
                Assemblies
              </h2>
              {!loadingAssemblies && (
                <span className="text-[10px] text-off tabular-nums">
                  {filteredAssemblies.length.toLocaleString()} parts
                </span>
              )}
            </div>

            <div className="relative mb-2">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-steel" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter assemblies..."
                className="w-full pl-8 pr-8 py-1.5 bg-rivet border border-surface-3 text-lift placeholder:text-off rounded text-sm focus:outline-none focus:border-sky"
                aria-label="Filter assemblies"
              />
              {searchQuery && (
                <button
                  onClick={() => {
                    setSearchQuery('');
                    setExpandedPart(null);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-steel hover:text-lift cursor-pointer"
                  aria-label="Clear filter"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {partTypes.length > 1 && (
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="w-full py-1.5 px-2 bg-rivet border border-surface-3 text-lift rounded text-xs focus:outline-none focus:border-sky cursor-pointer"
                aria-label="Filter by part type"
              >
                <option value="">All Types</option>
                {partTypes.map((pt) => (
                  <option key={pt.name} value={pt.name}>
                    {pt.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div ref={sidebarScrollRef} className="flex-1 overflow-y-auto min-h-0 scroll-shadow">
            {loadingAssemblies && (
              <div className="px-4 py-6 text-sm text-steel text-center">Loading assemblies...</div>
            )}

            {!loadingAssemblies && filteredAssemblies.length === 0 && (
              <div className="px-4 py-6 text-sm text-steel text-center">No assemblies found.</div>
            )}

            {!loadingAssemblies && filteredAssemblies.length > 0 && (
              <div style={{ height: sidebarVirtualizer.getTotalSize(), position: 'relative' }}>
                {sidebarVirtualizer.getVirtualItems().map((virtualRow) => {
                  const result = filteredAssemblies[virtualRow.index];
                  const isExpanded = expandedPart === result.partno;
                  const inSelection = selectedPartNumbers.has(normalizePart(result.partno));

                  return (
                    <div
                      key={result.partno}
                      ref={sidebarVirtualizer.measureElement}
                      data-index={virtualRow.index}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      <button
                        onClick={() => handleResultClick(result.partno)}
                        className={`w-full text-left px-4 py-2.5 cursor-pointer transition-colors duration-150 border-b border-surface-3 ${
                          isExpanded ? 'bg-surface-3' : 'bg-surface-1 hover:bg-surface-3'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-lift truncate">
                            {result.partno}
                          </span>
                          {inSelection && (
                            <span className="shrink-0 px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded bg-sky/20 text-sky leading-none">
                              selected
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-steel truncate block mt-0.5">
                          {result.descript}
                        </span>
                      </button>

                      {isExpanded && (
                        <div className="flex items-center gap-2 px-4 py-2 bg-surface-2 border-b border-surface-3">
                          <label htmlFor={`${pageId}-qty`} className="text-xs text-steel shrink-0">
                            Qty:
                          </label>
                          <input
                            id={`${pageId}-qty`}
                            ref={qtyInputRef}
                            type="number"
                            min={1}
                            value={addQty}
                            onChange={(e) => setAddQty(Math.max(1, parseInt(e.target.value) || 1))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                handleAdd(result);
                              }
                            }}
                            className="w-16 text-center bg-rivet border border-surface-3 rounded text-sm text-lift py-1 focus:outline-none focus:border-sky"
                            aria-label={`Quantity for ${result.partno}`}
                          />
                          <button
                            type="button"
                            onClick={() => handleAdd(result)}
                            disabled={busy}
                            className="px-3 py-1 bg-sky text-lift text-xs font-medium rounded cursor-pointer hover:brightness-110 transition-[filter] duration-150 disabled:opacity-50"
                          >
                            {inSelection ? 'Add More' : 'Add to List'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {preflight.pending && (
          <PreflightWarning
            result={preflight.pending.result}
            onProceed={preflight.proceed}
            onCancel={preflight.cancel}
            actionLabel={
              preflight.pending.action === 'print'
                ? 'Continue to Print'
                : preflight.pending.action === 'save'
                  ? 'Continue to Save'
                  : 'Continue to Preview'
            }
          />
        )}
        <PageHeader
          icon={Wrench}
          title="Work Orders"
          badge={
            items.length > 0 ? (
              <span className="text-xs text-steel bg-surface-3 px-2 py-0.5 rounded">
                {items.length} items
              </span>
            ) : undefined
          }
          actions={
            <>
              <button
                onClick={clearList}
                disabled={items.length === 0 || busy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-sm text-steel
                           border border-surface-3 hover:text-lift hover:border-surface-4
                           cursor-pointer transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]
                           disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label="Clear all work orders from list"
              >
                Clear All
              </button>
              <PrintActions
                printLabel="Print"
                onPrint={() => runDocumentAction('print')}
                onSave={() => runDocumentAction('save')}
                onPreview={() => runDocumentAction('preview')}
                disabled={items.length === 0 || busy}
                printing={busy}
              />
              <PrintSettingsPopover reportType="work_order" />
            </>
          }
        />

        {items.length === 0 && (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
            <Wrench size={48} className="text-surface-3 mb-4" />
            <h2 className="text-lg font-semibold text-lift mb-2">No work orders selected</h2>
            <p className="text-sm text-steel max-w-md mb-4">
              Select an assembly from the sidebar for ad hoc printing.
            </p>
          </div>
        )}

        {items.length > 0 && (
          <div className="flex-1 flex flex-col min-h-0">
            <div
              className="grid items-center px-4 h-9 bg-surface-2 border-b-2 border-surface-4 text-xs font-bold uppercase tracking-wide text-steel select-none"
              style={{ gridTemplateColumns: WO_GRID_TEMPLATE }}
            >
              <div className="px-3">Part Number</div>
              <div className="px-3">Description</div>
              <div className="px-3 text-center">Qty</div>
              <div className="px-3 text-center">Components</div>
              <div className="px-3" />
            </div>

            <div className="flex-1 overflow-y-auto scroll-shadow">
              {items.map((item, index) => {
                const partNumber = item.part_number;
                const bomOpen = !!expandedBomRows[item.id];
                const bomChildren = bomChildrenByPart[partNumber] ?? [];
                const bomLoading = !!bomLoadingByPart[partNumber];
                const bomError = bomErrorByPart[partNumber] ?? '';
                const assemblyChildren = bomChildren.filter(isAssemblyComponent);

                return (
                  <div key={item.id} className="border-b border-surface-3">
                    <div
                      className={`grid items-center px-4 py-2 ${
                        index % 2 === 0 ? 'bg-graphite' : 'bg-surface-1'
                      }`}
                      style={{ gridTemplateColumns: WO_GRID_TEMPLATE }}
                    >
                      <div className="px-3">
                        <button
                          type="button"
                          className="text-sky text-sm font-medium hover:underline cursor-pointer bg-transparent border-none p-0 font-inherit text-left"
                          onClick={() =>
                            navigate(`/inventory?search=${encodeURIComponent(partNumber)}`)
                          }
                        >
                          {partNumber}
                        </button>
                      </div>
                      <div className="px-3 text-steel text-sm truncate" title={item.description}>
                        {item.description}
                      </div>
                      <div className="px-3 flex justify-center">
                        <input
                          type="number"
                          min={1}
                          value={item.qty}
                          onChange={(e) =>
                            updateQty(item.id, Math.max(1, parseInt(e.target.value) || 1))
                          }
                          className="w-16 text-center bg-rivet border border-surface-3 rounded text-sm text-lift py-0.5 focus:outline-none focus:border-sky"
                          aria-label={`Quantity for ${partNumber}`}
                        />
                      </div>
                      <div className="px-3 flex justify-center">
                        <button
                          type="button"
                          onClick={() => toggleBomRow(item)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-surface-3 text-[10px] font-semibold uppercase tracking-wide text-steel hover:text-lift hover:border-surface-4"
                          aria-label={`${bomOpen ? 'Hide' : 'View'} components for ${partNumber}`}
                        >
                          {bomOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          {bomOpen ? 'Hide BOM' : 'View BOM'}
                        </button>
                      </div>
                      <div className="px-3 flex justify-center">
                        <button
                          onClick={() => removeFromList(item.id)}
                          className="text-steel hover:text-error cursor-pointer transition-colors"
                          aria-label={`Remove ${partNumber} from list`}
                          title="Remove from list"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    {bomOpen && (
                      <div className="px-6 pt-1 pb-3 bg-surface-2/40">
                        <p className="text-[11px] text-steel mb-2">
                          Direct components for{' '}
                          <span className="font-semibold text-lift">{partNumber}</span>. Add
                          assembly components to this ad hoc print list as needed.
                        </p>

                        {bomLoading && (
                          <div className="text-xs text-steel py-1">Loading components...</div>
                        )}

                        {!bomLoading && bomError && (
                          <div className="text-xs text-error py-1 flex items-center gap-3">
                            <span>Failed to load components: {bomError}</span>
                            <button
                              type="button"
                              onClick={() => void loadDirectComponents(partNumber)}
                              className="text-[11px] px-2 py-0.5 rounded border border-surface-3 text-steel hover:text-lift hover:border-surface-4"
                            >
                              Retry
                            </button>
                          </div>
                        )}

                        {!bomLoading && !bomError && bomChildren.length === 0 && (
                          <div className="text-xs text-steel py-1">
                            No direct components found for this part.
                          </div>
                        )}

                        {!bomLoading && !bomError && bomChildren.length > 0 && (
                          <>
                            <div className="rounded border border-surface-3 overflow-x-auto">
                              <div className="min-w-[650px]">
                                <div className="grid grid-cols-[minmax(130px,1fr)_minmax(220px,2fr)_90px_90px_120px] bg-surface-2 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-steel">
                                  <div>Component</div>
                                  <div>Description</div>
                                  <div className="text-center">Qty</div>
                                  <div className="text-center">Kind</div>
                                  <div className="text-center">Add</div>
                                </div>
                                {bomChildren.map((component, componentIndex) => {
                                  const qty = scaledComponentQty(component, item.qty);
                                  const assembly = isAssemblyComponent(component);
                                  const inSelection = selectedPartNumbers.has(
                                    normalizePart(component.part_number),
                                  );

                                  return (
                                    <div
                                      key={`${component.part_number}-${componentIndex}`}
                                      className={`grid grid-cols-[minmax(130px,1fr)_minmax(220px,2fr)_90px_90px_120px] items-center px-3 py-1.5 border-t border-surface-3 text-xs ${
                                        componentIndex % 2 === 0 ? 'bg-surface-1' : 'bg-graphite'
                                      }`}
                                    >
                                      <button
                                        type="button"
                                        className="text-sky hover:underline text-left truncate"
                                        onClick={() =>
                                          navigate(
                                            `/inventory?search=${encodeURIComponent(component.part_number)}`,
                                          )
                                        }
                                        title="View in inventory"
                                      >
                                        {component.part_number}
                                      </button>
                                      <div
                                        className="text-steel truncate"
                                        title={component.description}
                                      >
                                        {component.description}
                                      </div>
                                      <div className="text-center tabular-nums">{qty}</div>
                                      <div className="text-center">
                                        <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-surface-3 text-lift">
                                          {assembly ? 'Assembly' : 'Purchased'}
                                        </span>
                                      </div>
                                      <div className="text-center">
                                        {assembly ? (
                                          <button
                                            type="button"
                                            onClick={() => queueComponentWorkOrder(item, component)}
                                            disabled={busy}
                                            className="px-2 py-1 rounded text-[10px] font-semibold uppercase bg-sky/20 text-sky hover:bg-sky/30 disabled:opacity-50"
                                          >
                                            {inSelection ? 'Add More' : 'Add WO'}
                                          </button>
                                        ) : (
                                          <span className="text-[10px] text-off">No WO</span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                            <p className="mt-2 text-[11px] text-off">
                              {assemblyChildren.length} assembly component
                              {assemblyChildren.length === 1 ? '' : 's'} can be added.
                            </p>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between px-6 py-2 border-t border-surface-3 text-xs text-steel">
              <span>
                {items.length} work order{items.length !== 1 ? 's' : ''} selected
              </span>
              <span className="tabular-nums">
                Total qty: {items.reduce((sum, i) => sum + i.qty, 0).toLocaleString()}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
