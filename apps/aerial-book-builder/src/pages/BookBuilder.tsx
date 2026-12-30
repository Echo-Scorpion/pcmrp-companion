import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { BookOpen, AlertTriangle, CheckCircle2, Settings2 } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { PreflightWarning } from '../components/PreflightWarning';
import { useDrawingPreflight, type DocumentAction } from '../hooks/useDrawingPreflight';
import { PageHeader } from '../components/PageHeader';
import { SalesOrderSelector } from '../components/SalesOrderSelector';
import { BomTreeViewer } from '../components/BomTreeViewer';
import { PrintActions } from '../components/PrintActions';
import { PrintSettingsPopover } from '../components/PrintSettingsPopover';
import { ProgressStepper, type StepDef } from '../components/ProgressStepper';
import { SectionDropdown } from '../components/SectionDropdown';
import { useReactiveData } from '../hooks/useReactiveData';
import { usePrintActions } from '../hooks/usePrintActions';
import { usePrintSettings } from '../hooks/usePrintSettings';
import { usePrintRequestIdentity } from '../hooks/usePrintRequestIdentity';
import { useShortcutListeners } from '../hooks/useShortcutListeners';
import { usePartTypes } from '../hooks/usePartTypes';
import { useToast } from '../hooks/useToast';
import { useAerialContext } from '../hooks/useAerialContext';
import { useSalesOrderContext } from '../context/SalesOrderContext';
import { sidecarCall } from '../hooks/useSidecar';
import { useCurrentUser } from '../hooks/useCurrentUser';
import type { BomNode, PreflightResult } from '../types';
import { compressSerial } from '../utils/compressSerial';

/** Section checkbox state for book generation */
interface SectionState {
  cover: boolean;
  checklist: boolean;
  top_level_bom: boolean;
  expanded_boms: boolean;
  shipout: boolean;
  shortage: boolean;
  bom_comments: boolean;
  work_orders: Record<string, boolean>;
  shipout_types: Record<string, boolean>;
}

const DEFAULT_SECTIONS: Omit<SectionState, 'work_orders' | 'shipout_types'> = {
  cover: true,
  checklist: true,
  top_level_bom: true,
  expanded_boms: true,
  shipout: true,
  shortage: true,
  bom_comments: false,
};

/** Skeleton row widths (deterministic to avoid re-render flicker) */
const SKELETON_WIDTHS = [120, 160, 100, 140, 180, 110, 130, 150];
const SKELETON_INDENTS = [0, 0, 24, 24, 48, 24, 0, 24];

function normalizePartNumber(partNumber: string): string {
  return partNumber.trim().toUpperCase();
}

/**
 * Production Book Builder
 *
 * Layout: SalesOrderSelector (280px left sidebar) | Header + Filter + BOM Tree (right)
 */
export function BookBuilder() {
  // Aerial selection from shared context (persisted via session)
  const { selectedAerials, setSelectedAerials } = useAerialContext();
  // SO-driven selection: line items resolve to part numbers used by IPC
  const { selectedSalesOrders, setSelectedSalesOrders, setSelectedLineItems } =
    useSalesOrderContext();
  const { currentUser } = useCurrentUser();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast: urlToast } = useToast();

  // SO-first: when SOs are selected, pass sales_order to backend; otherwise use aerials
  const hasSoSelection = selectedSalesOrders.length > 0;
  const selectionTrigger = hasSoSelection ? selectedSalesOrders : selectedAerials;
  const hasSelection = selectionTrigger.length > 0;

  // Auto-select aerial from URL param (e.g., ?aerial=X from Schedule navigation)
  useEffect(() => {
    const aerialParam = searchParams.get('aerial');
    if (!aerialParam) return;

    // Clear the URL param so it doesn't persist on refresh
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('aerial');
        return next;
      },
      { replace: true },
    );

    // Validate the aerial exists via IPC
    sidecarCall<{ valid: boolean }>('validate_aerial', { aerial: aerialParam })
      .then((result) => {
        if (result.valid) {
          setSelectedAerials([aerialParam]);
        } else {
          urlToast({
            type: 'error',
            message: `Aerial "${aerialParam}" not found in open orders.`,
          });
        }
      })
      .catch(() => {
        // Best-effort: select it anyway (validation IPC may not exist)
        setSelectedAerials([aerialParam]);
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Selected part in BOM tree (persists across type overrides)
  const [selectedPart, setSelectedPart] = useState<string | null>(null);

  const bookSelectionKey = useMemo(
    () =>
      JSON.stringify({
        mode: hasSoSelection ? 'sales_order' : 'aerial',
        salesOrders: selectedSalesOrders,
        aerials: selectedAerials,
      }),
    [hasSoSelection, selectedSalesOrders, selectedAerials],
  );
  const [forcedWorkOrderPartNumbers, setForcedWorkOrderPartNumbers] = useState<Set<string>>(
    () => new Set(),
  );

  // Only the latest action in this book may select a row. Even clicking the
  // same row again supersedes a pending edit. Null means the view has closed.
  const selectionIntent = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    selectionIntent.current = Symbol('book');
    setSelectedPart(null);
    return () => {
      selectionIntent.current = null;
    };
  }, [bookSelectionKey]);

  const selectPart = useCallback((partNumber: string) => {
    selectionIntent.current = Symbol('row');
    setSelectedPart(partNumber);
  }, []);

  useEffect(() => {
    setForcedWorkOrderPartNumbers(new Set());
  }, [bookSelectionKey]);

  // Part types from shared context
  const { partTypes } = usePartTypes();

  // Section selection state (persisted to localStorage)
  const [sections, setSections] = useState<SectionState>(() => {
    try {
      const saved = localStorage.getItem('bookbuilder-sections');
      if (saved) return JSON.parse(saved);
    } catch {
      /* fall through */
    }
    return { ...DEFAULT_SECTIONS, work_orders: {}, shipout_types: {} };
  });

  // Initialize work_orders and shipout_types when partTypes arrive or change
  useEffect(() => {
    if (partTypes.length > 0) {
      setSections((prev) => {
        const woDefaults: Record<string, boolean> = {};
        for (const t of partTypes) {
          if (t.is_work_order) {
            woDefaults[t.name] = prev.work_orders[t.name] ?? true;
          }
        }
        const soDefaults: Record<string, boolean> = {};
        for (const t of partTypes) {
          if (t.show_in_shipout) {
            soDefaults[t.name] = prev.shipout_types[t.name] ?? true;
          }
        }
        return { ...prev, work_orders: woDefaults, shipout_types: soDefaults };
      });
    }
  }, [partTypes]);

  // Persist sections to localStorage on change
  useEffect(() => {
    localStorage.setItem('bookbuilder-sections', JSON.stringify(sections));
  }, [sections]);

  // Work order types from the registry
  const workOrderTypes = useMemo(() => partTypes.filter((t) => t.is_work_order), [partTypes]);

  // Shipout types from the registry
  const shipoutTypes = useMemo(() => partTypes.filter((t) => t.show_in_shipout), [partTypes]);

  // Reactive BOM loading via useReactiveData
  const buildBomParams = useCallback(
    (selection: string[]) => (hasSoSelection ? { sales_order: selection } : { aerials: selection }),
    [hasSoSelection],
  );

  const {
    data: bomTrees,
    ready: bookReady,
    loading: bomLoading,
    error: bomError,
    refetch: bomRefetch,
  } = useReactiveData<BomNode[][]>('explode_bom', selectionTrigger, buildBomParams);

  const bomTree = useMemo(() => (bomTrees ?? []).flat(), [bomTrees]);

  const handleTypeOverride = useCallback(
    async (partNumber: string, newType: string) => {
      const intent = Symbol('type change');
      selectionIntent.current = intent;
      await sidecarCall('set_override', {
        part_number: partNumber,
        ticket_type: newType,
        user_id: currentUser?.id,
      });
      if (!selectionIntent.current) return;
      if (selectionIntent.current === intent) setSelectedPart(partNumber);
      // A part may also occur in the newly selected book.
      void bomRefetch();
    },
    [bomRefetch, currentUser],
  );

  // Section count: "N of M sections selected"
  const sectionCount = useMemo(() => {
    const allChecks: boolean[] = [
      sections.cover,
      sections.checklist,
      sections.top_level_bom,
      sections.expanded_boms,
      sections.shipout,
      sections.shortage,
      sections.bom_comments,
      ...Object.values(sections.work_orders),
      ...Object.values(sections.shipout_types),
    ];
    const total = allChecks.length;
    const selected = allChecks.filter(Boolean).length;
    return { selected, total };
  }, [sections]);

  // Detect whether all section toggles are at their defaults
  const sectionsAreDefault = useMemo(() => {
    for (const [key, defaultVal] of Object.entries(DEFAULT_SECTIONS)) {
      if (sections[key as keyof typeof DEFAULT_SECTIONS] !== defaultVal) return false;
    }
    // Work orders: all should be true
    for (const val of Object.values(sections.work_orders)) {
      if (!val) return false;
    }
    // Shipout types: all should be true
    for (const val of Object.values(sections.shipout_types)) {
      if (!val) return false;
    }
    return true;
  }, [sections]);

  // Show customization dropdowns: auto-expand when not at defaults
  const [showCustomize, setShowCustomize] = useState(!sectionsAreDefault);

  // Auto-expand when user changes a section away from default
  useEffect(() => {
    if (!sectionsAreDefault) setShowCustomize(true);
  }, [sectionsAreDefault]);

  // Section dropdown items
  const bookContentItems = useMemo(
    () => [
      { key: 'cover', label: 'Cover Page' },
      { key: 'checklist', label: 'Production Checklist' },
      { key: 'top_level_bom', label: 'Top-Level BOM' },
      { key: 'expanded_boms', label: 'Expanded BOMs' },
      { key: 'shipout', label: 'Shipout List' },
      { key: 'shortage', label: 'Shortage Report' },
    ],
    [],
  );

  const workOrderItems = useMemo(
    () =>
      workOrderTypes.map((t) => ({
        key: t.name,
        label: `${t.name} Orders`,
        color: t.color,
      })),
    [workOrderTypes],
  );

  const shipoutItems = useMemo(
    () =>
      shipoutTypes.map((t) => ({
        key: t.name,
        label: t.name,
        color: t.color,
      })),
    [shipoutTypes],
  );

  const miscItems = useMemo(() => [{ key: 'bom_comments', label: 'BOM Comments' }], []);

  // Derived checked records for SectionDropdown
  const bookContentChecked = useMemo(
    () => ({
      cover: sections.cover,
      checklist: sections.checklist,
      top_level_bom: sections.top_level_bom,
      expanded_boms: sections.expanded_boms,
      shipout: sections.shipout,
      shortage: sections.shortage,
    }),
    [sections],
  );

  const miscChecked = useMemo(
    () => ({
      bom_comments: sections.bom_comments,
    }),
    [sections],
  );

  // Section change handlers
  const handleBookContentChange = useCallback((key: string, value: boolean) => {
    setSections((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleWorkOrderChange = useCallback((key: string, value: boolean) => {
    setSections((prev) => ({
      ...prev,
      work_orders: { ...prev.work_orders, [key]: value },
    }));
  }, []);

  const handleShipoutTypeChange = useCallback((key: string, value: boolean) => {
    setSections((prev) => ({
      ...prev,
      shipout_types: { ...prev.shipout_types, [key]: value },
    }));
  }, []);

  const handleMiscChange = useCallback((key: string, value: boolean) => {
    setSections((prev) => ({ ...prev, [key]: value }));
  }, []);

  const bookRequest = useMemo(
    () => ({
      ...(hasSoSelection ? { sales_order: selectedSalesOrders } : { aerials: selectedAerials }),
      sections,
      forced_work_order_part_numbers: Array.from(forcedWorkOrderPartNumbers),
    }),
    [hasSoSelection, selectedSalesOrders, selectedAerials, sections, forcedWorkOrderPartNumbers],
  );
  const buildPrintParams = useCallback(
    () => ({
      ...bookRequest,
      idempotency_key: crypto.randomUUID(),
      delivery_mode: 'pdf',
      requested_by: currentUser?.display_name ?? currentUser?.id ?? 'unknown_user',
    }),
    [bookRequest, currentUser],
  );

  const buildFilename = useCallback(() => {
    const label = hasSoSelection ? selectedSalesOrders.join(', ') : compressSerial(selectedAerials);
    return `Production Book - ${label}.pdf`;
  }, [hasSoSelection, selectedSalesOrders, selectedAerials]);

  const { handlePreview, handleSavePdf } = usePrintActions({
    generateMethod: 'deliver_production_book',
    buildParams: buildPrintParams,
    buildFilename,
    reportType: 'book',
  });

  // Print settings (configured in Admin > Printing)
  const { addToast } = useToast();
  const printSettings = usePrintSettings('book');

  // Handle lead time override from BOM tree
  const handleLeadTimeOverride = useCallback(
    async (partNumber: string, days: number) => {
      try {
        await sidecarCall('set_part_lead_override', {
          part_number: partNumber.toUpperCase(),
          lead_days: days,
        });
        addToast({ type: 'success', message: `Lead time set to ${days}d for ${partNumber}` });
        bomRefetch();
      } catch (err) {
        addToast({
          type: 'error',
          message: `Failed to set lead time: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [addToast, bomRefetch],
  );

  const handleWorkOrderForceToggle = useCallback((partNumber: string, nextForced: boolean) => {
    const normalizedPartNumber = normalizePartNumber(partNumber);
    setForcedWorkOrderPartNumbers((prev) => {
      const next = new Set(prev);
      if (nextForced) next.add(normalizedPartNumber);
      else next.delete(normalizedPartNumber);
      return next;
    });
  }, []);

  // Printing state for button feedback
  const [printing, setPrinting] = useState(false);
  const [printStep, setPrintStep] = useState(0); // 0=idle, 1=exploding, 2=generating, 3=building, 4=printing
  const { get: printRequestIdentity, find: unresolvedPrintRequest } = usePrintRequestIdentity();
  const requestCheckedPrint = useRef<() => void>(() => {});

  const printRequest = useMemo(
    () => ({
      ...bookRequest,
      delivery_mode: 'print',
      printer_name: printSettings.printerName,
      copies: printSettings.copies,
      staple_position: printSettings.staplePosition,
      staple: printSettings.staple,
      requested_by: currentUser?.display_name ?? currentUser?.id ?? 'unknown_user',
    }),
    [bookRequest, printSettings, currentUser],
  );

  const doDirectPrint = useCallback(
    async (reviewed: PreflightResult) => {
      if (!printSettings.printerName) {
        addToast({ type: 'error', message: 'No printer selected. Configure in Admin > Printing.' });
        return;
      }
      setPrinting(true);
      setPrintStep(1); // Exploding BOM

      // Simulate step progression (the backend does it all in one call)
      const stepTimer1 = setTimeout(() => setPrintStep(2), 800); // Generating sections
      const stepTimer2 = setTimeout(() => setPrintStep(3), 2000); // Building PDF

      try {
        const identity = printRequestIdentity(printRequest, reviewed);
        const accepted = identity.reviewed ?? reviewed;
        const result = await sidecarCall<{
          status: 'submitted' | 'completed' | 'pending' | 'running' | 'partial' | 'failed';
          jobs_sent?: number;
          message?: string;
          regenerate_allowed?: boolean;
        }>('deliver_production_book', {
          ...printRequest,
          idempotency_key: identity.idempotencyKey,
          preparation_id: accepted.preparation_id,
          accepted_warning_ids: accepted.warning_ids,
        });
        if (result.status === 'failed' || result.status === 'partial') {
          if (result.regenerate_allowed === true) identity.forget();
          throw new Error(
            result.message || 'Check Print History to recover only the affected packets.',
          );
        }
        if (result.status === 'pending' || result.status === 'running') {
          throw new Error(
            result.message || 'This Production Book delivery is already in progress.',
          );
        }
        identity.forget();
        setPrintStep(4); // Sending to printer (brief flash)
        addToast({
          type: 'success',
          message:
            result.message || `Submitted ${result.jobs_sent ?? 0} Production Book print job(s).`,
          action: { label: 'Print Again', onClick: () => requestCheckedPrint.current() },
        });
        // P2A reminder toast
        const serial = hasSoSelection
          ? selectedSalesOrders.join(', ')
          : compressSerial(selectedAerials);
        addToast({
          type: 'info',
          message: `Remember to run Convert Parts to Assemblies in PCMRP for ${serial}`,
          duration: 10000,
        });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Print failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);
      setPrinting(false);
      setPrintStep(0);
    },
    [
      hasSoSelection,
      selectedSalesOrders,
      selectedAerials,
      printSettings.printerName,
      printRequest,
      printRequestIdentity,
      addToast,
    ],
  );

  // Show a "Print now?" suggestion toast after preview/save
  const showPrintSuggestion = useCallback(() => {
    if (!printSettings.printerName) return;
    addToast({
      type: 'info',
      message: 'Book ready \u2014 Print now?',
      duration: 10000,
      action: { label: 'Print', onClick: () => requestCheckedPrint.current() },
    });
  }, [printSettings.printerName, addToast]);

  // Execute the pending action after pre-flight (or immediately if no issues)
  const executePendingAction = useCallback(
    (action: DocumentAction, reviewed: PreflightResult) => {
      if (action === 'print') {
        void doDirectPrint(reviewed);
      } else if (action === 'preview') {
        handlePreview({
          preparation_id: reviewed.preparation_id,
          accepted_warning_ids: reviewed.warning_ids,
        }).then((opened) => {
          if (opened) showPrintSuggestion();
        });
      } else if (action === 'save') {
        handleSavePdf({
          preparation_id: reviewed.preparation_id,
          accepted_warning_ids: reviewed.warning_ids,
        }).then((saved) => {
          if (saved) showPrintSuggestion();
        });
      }
    },
    [doDirectPrint, handlePreview, handleSavePdf, showPrintSuggestion],
  );

  const preflight = useDrawingPreflight(bookRequest, executePendingAction, bookReady);
  const { run: runPreflight, checking: preflightLoading } = preflight;
  const handleDirectPrint = useCallback(() => {
    if (!bookReady || printing || preflightLoading) return;
    const pending = unresolvedPrintRequest(printRequest);
    if (pending?.reviewed) return doDirectPrint(pending.reviewed);
    return runPreflight('print');
  }, [
    bookReady,
    printing,
    preflightLoading,
    unresolvedPrintRequest,
    printRequest,
    doDirectPrint,
    runPreflight,
  ]);
  useLayoutEffect(() => {
    // Toasts may outlive the selection or page that created them.
    requestCheckedPrint.current = () => {
      void handleDirectPrint();
    };
    return () => {
      requestCheckedPrint.current = () => {};
    };
  }, [handleDirectPrint]);
  const preflightResult = preflight.pending?.result;
  const preflightPending = preflight.pending?.action;

  // Wrap actions through pre-flight
  const handlePreviewWithPreflight = useCallback(() => runPreflight('preview'), [runPreflight]);
  const handleSaveWithPreflight = useCallback(() => runPreflight('save'), [runPreflight]);

  // Shortcut listeners
  useShortcutListeners(handleDirectPrint);

  // Compute BOM stats for progress bars
  const bomStats = useMemo(() => {
    if (!bomTree || bomTree.length === 0) return null;
    let total = 0;
    let shorts = 0;
    let available = 0;
    function walk(nodes: BomNode[]) {
      for (const node of nodes) {
        total++;
        if (node.net_needed > 0) shorts++;
        else available++;
        walk(node.children);
      }
    }
    walk(bomTree);
    return { total, shorts, available };
  }, [bomTree]);

  const hasAerials = hasSelection;

  return (
    <div className="flex h-full">
      {/* Left sidebar: Sales Order Selector */}
      <div className="w-72 shrink-0 border-r border-surface-3 overflow-hidden">
        <SalesOrderSelector />
      </div>

      {/* Right panel */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {preflightResult && preflightPending && (
          <PreflightWarning
            result={preflightResult}
            onProceed={preflight.proceed}
            onCancel={preflight.cancel}
            actionLabel={
              preflightPending === 'print'
                ? 'Continue to Print'
                : preflightPending === 'save'
                  ? 'Continue to Save'
                  : 'Continue to Preview'
            }
          />
        )}
        <PageHeader
          icon={BookOpen}
          title="Book Builder"
          actions={
            <>
              <PrintActions
                printLabel="Print Book"
                onPrint={handleDirectPrint}
                onSave={handleSaveWithPreflight}
                onPreview={handlePreviewWithPreflight}
                disabled={!bookReady || printing || preflightLoading}
                printing={printing || preflightLoading}
              />
              <PrintSettingsPopover reportType="book" />
            </>
          }
        />

        {/* Filter row - only show when aerials selected */}
        {hasSelection && (
          <p className="px-6 py-2 text-xs text-steel border-b border-surface-3">
            {bookReady ? (
              'One unit per book. Production Orders use the full remaining sales-order quantity.'
            ) : (
              <span role="status">
                {bomError ? 'Could not update this book.' : 'Updating selected orders…'}
              </span>
            )}
          </p>
        )}
        {hasAerials && (
          <div className="border-b border-surface-3">
            <div className="flex items-center gap-3 px-6 py-3">
              {/* Customize Sections toggle */}
              <button
                onClick={() => setShowCustomize((v) => !v)}
                className={`flex items-center gap-1.5 px-2 py-1 text-xs rounded cursor-pointer transition-colors ${
                  showCustomize || !sectionsAreDefault
                    ? 'bg-sky/10 text-sky'
                    : 'text-steel hover:text-lift bg-surface-3'
                }`}
                title={
                  showCustomize
                    ? 'Hide section customization'
                    : 'Customize which sections are included in the book'
                }
              >
                <Settings2 size={12} />
                {sectionsAreDefault ? 'Customize Sections...' : 'Sections (customized)'}
              </button>

              <span className="text-xs text-off tabular-nums">
                {sectionCount.selected} of {sectionCount.total} sections selected
              </span>

              <div className="flex-1" />

              <button
                onClick={() => {
                  setSelectedAerials([]);
                  setSelectedSalesOrders([]);
                  setSelectedLineItems([]);
                }}
                className="px-2 py-1 text-xs text-steel hover:text-lift bg-surface-3 rounded cursor-pointer transition-colors"
                title="Remove all selected aerials and reset to empty selection"
              >
                Clear Selection
              </button>
            </div>

            {/* Collapsible section dropdowns */}
            {showCustomize && (
              <div className="flex items-center gap-3 px-6 pb-3">
                <SectionDropdown
                  label="Book Contents"
                  items={bookContentItems}
                  checked={bookContentChecked}
                  onChange={handleBookContentChange}
                />
                <SectionDropdown
                  label="Work Orders"
                  items={workOrderItems}
                  checked={sections.work_orders}
                  onChange={handleWorkOrderChange}
                />
                {sections.shipout && shipoutItems.length > 0 && (
                  <SectionDropdown
                    label="Shipout Types"
                    items={shipoutItems}
                    checked={sections.shipout_types}
                    onChange={handleShipoutTypeChange}
                  />
                )}
                <SectionDropdown
                  label="Misc"
                  items={miscItems}
                  checked={miscChecked}
                  onChange={handleMiscChange}
                />
                {!sectionsAreDefault && (
                  <button
                    onClick={() => {
                      const reset: SectionState = {
                        ...DEFAULT_SECTIONS,
                        work_orders: {},
                        shipout_types: {},
                      };
                      setSections(reset);
                      localStorage.removeItem('bookbuilder-sections');
                    }}
                    className="px-2 py-1 text-xs text-steel hover:text-lift bg-surface-3 rounded cursor-pointer transition-colors"
                    title="Reset all section toggles to their default on/off state"
                  >
                    Reset
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* BOM shortage status message */}
        {bookReady && bomStats && bomStats.total > 0 && (
          <div className="flex items-center gap-2 px-6 py-2 border-b border-surface-3">
            {bomStats.shorts > 0 ? (
              <>
                <AlertTriangle size={14} className="text-warning shrink-0" />
                <span className="text-sm text-warning">
                  {bomStats.shorts} part{bomStats.shorts !== 1 ? 's' : ''} short
                </span>
                <span className="text-xs text-steel">
                  — review required quantities before printing
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 size={14} className="text-success shrink-0" />
                <span className="text-sm text-success">All parts in stock — ready to print</span>
              </>
            )}
            <span className="text-xs text-off ml-auto">{bomStats.total} parts in BOM</span>
          </div>
        )}

        {/* Progress stepper during print/generate */}
        {printing && printStep > 0 && (
          <div className="px-6 py-3 border-b border-surface-3 bg-surface-1">
            <ProgressStepper steps={buildPrintSteps(printStep)} />
          </div>
        )}

        {/* Main area: BOM tree (fills remaining height, table scrolls internally) */}
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden p-6">
          <div className="flex-1 min-h-0 flex flex-col">
            {bomLoading && !bomTrees ? (
              <BomSkeleton />
            ) : bomError ? (
              <div role="alert" className="flex items-center gap-3 text-sm py-4">
                <p className="text-error">{bomError}</p>
                <button
                  type="button"
                  onClick={bomRefetch}
                  className="rounded border border-sky px-3 py-1.5 font-medium text-sky hover:bg-sky/10 focus-visible:outline-2"
                >
                  Retry selection
                </button>
              </div>
            ) : !hasAerials ? (
              <EmptyState />
            ) : (
              <div
                className="flex flex-1 flex-col min-h-0"
                inert={!bookReady}
                aria-busy={!bookReady}
              >
                <BomTreeViewer
                  tree={bomTree}
                  onOverride={handleTypeOverride}
                  onWorkOrderForceToggle={handleWorkOrderForceToggle}
                  forcedWorkOrderPartNumbers={forcedWorkOrderPartNumbers}
                  onLeadTimeOverride={handleLeadTimeOverride}
                  selectedPartNumber={selectedPart}
                  onSelectRow={selectPart}
                  breadcrumb={[
                    'Book Builder',
                    !bookReady
                      ? 'Previous selection'
                      : hasSoSelection
                        ? selectedSalesOrders.join(', ')
                        : compressSerial(selectedAerials),
                  ]}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ────────────────── Helpers ────────────────── */

const PRINT_STEP_LABELS = ['BOM Explosion', 'Section Generation', 'PDF Build', 'Print'];

function buildPrintSteps(currentStep: number): StepDef[] {
  return PRINT_STEP_LABELS.map((label, i) => {
    const stepNum = i + 1;
    let status: StepDef['status'] = 'pending';
    if (stepNum < currentStep) status = 'completed';
    else if (stepNum === currentStep) status = 'active';
    return { label, status };
  });
}

/* ────────────────── Sub-components ────────────────── */

/** Empty state when no aerials selected */
function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center py-20">
      <BookOpen size={48} className="text-surface-3 mb-4" />
      <h2 className="text-lg font-semibold text-lift mb-2">No aerials selected</h2>
      <p className="text-sm text-steel max-w-md text-center mb-4">
        Select aerials from the sidebar to begin building a production book.
      </p>
      <button
        onClick={() => {
          const sidebarInput = document.querySelector<HTMLInputElement>('[data-aerial-search]');
          sidebarInput?.focus();
        }}
        className="px-4 py-2 bg-sky text-lift rounded text-sm font-medium cursor-pointer hover:opacity-90 transition-opacity"
      >
        Select an aerial
      </button>
    </div>
  );
}

/** Skeleton loading state while BOM is exploding */
function BomSkeleton() {
  return (
    <div className="space-y-2 py-4">
      <div className="h-5 bg-surface-3 rounded w-48 animate-pulse" />
      <div className="space-y-1.5 mt-4">
        {SKELETON_WIDTHS.map((w, i) => (
          <div key={`skel-${w}-${i}`} className="flex items-center gap-3">
            <div
              className="h-4 bg-surface-3 rounded animate-pulse"
              style={{
                width: `${w}px`,
                marginLeft: `${SKELETON_INDENTS[i]}px`,
              }}
            />
            <div className="h-4 bg-surface-3 rounded w-32 animate-pulse" />
            <div className="h-4 bg-surface-3 rounded w-16 animate-pulse" />
            <div className="flex-1" />
            <div className="h-4 bg-surface-3 rounded w-10 animate-pulse" />
            <div className="h-4 bg-surface-3 rounded w-10 animate-pulse" />
            <div className="h-4 bg-surface-3 rounded w-10 animate-pulse" />
          </div>
        ))}
      </div>
    </div>
  );
}
