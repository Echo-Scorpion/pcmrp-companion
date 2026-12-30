import { useState, useEffect, useCallback, useMemo, useRef, memo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Search,
  FileText,
  FolderOpen,
  RefreshCw,
  Eye,
  EyeOff,
  Check,
  AlertTriangle,
  Copy,
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Loading } from '../components/Loading';
import { PageHeader } from '../components/PageHeader';
import { ResizablePane } from '../components/ResizablePane';
import { CopyableText } from '../components/CopyableText';
import { PartTooltip } from '../components/PartTooltip';
import { convertFileSrc } from '@tauri-apps/api/core';
import { formatDate } from '../utils/formatDate';
import { sidecarCall } from '../hooks/useSidecar';
import { cacheGet, cacheSet } from '../lib/sidecarCache';
import { useToast } from '../hooks/useToast';
import { compileSearch } from '../lib/search';
import { useShortcutListeners } from '../hooks/useShortcutListeners';
import { useLogger } from '../hooks/useLogger';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';

interface DrawingInfo {
  filename: string;
  matched: boolean;
  matched_part: string;
  part_description: string;
  file_size: number;
  modified_date: string;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Skeleton row for loading state */
function SkeletonRow() {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <div className="w-6 h-4 bg-surface-3 rounded animate-pulse" />
      <div className="flex-1 h-4 bg-surface-3 rounded animate-pulse" />
    </div>
  );
}

/* ── Memoized drawing list row ──────────────────────────────────── */

interface DrawingListRowProps {
  drawing: DrawingInfo;
  isSelected: boolean;
  isEven: boolean;
  vRowStart: number;
  rowHeight: number;
  onSelect: () => void;
  onContextMenu: (e: React.MouseEvent, drawing: DrawingInfo) => void;
}

const DrawingListRow = memo(function DrawingListRow({
  drawing,
  isSelected,
  isEven,
  vRowStart,
  rowHeight,
  onSelect,
  onContextMenu,
}: DrawingListRowProps) {
  return (
    <button
      onClick={onSelect}
      onContextMenu={(e) => onContextMenu(e, drawing)}
      className={`w-full flex items-center gap-2 px-3 text-left cursor-pointer transition-colors ${
        isSelected
          ? 'bg-rivet border-l-2 border-l-sky'
          : isEven
            ? 'bg-graphite hover:bg-surface-3 border-l-2 border-l-transparent'
            : 'bg-surface-1 hover:bg-surface-3 border-l-2 border-l-transparent'
      }`}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: rowHeight,
        transform: `translateY(${vRowStart}px)`,
      }}
    >
      {/* Match indicator icon */}
      <span
        className={`inline-flex items-center justify-center w-5 h-5 rounded shrink-0 ${
          drawing.matched ? 'text-success' : 'text-warning'
        }`}
        title={drawing.matched ? 'Matched to a part number' : 'No matching part number found'}
      >
        {drawing.matched ? <Check size={14} /> : <AlertTriangle size={14} />}
      </span>

      {/* Filename */}
      <span className="text-sm text-lift truncate">{drawing.filename}</span>
    </button>
  );
});

export function DrawingBrowser() {
  const { logAction } = useLogger('drawing-browser');
  const { addToast } = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') ?? '';
  const [drawings, setDrawings] = useState<DrawingInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState(urlSearch);
  const [selectedFilename, setSelectedFilename] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'matched' | 'unmatched'>('all');
  const [showPreview, setShowPreview] = useState(true);
  const [drawingsPath, setDrawingsPath] = useState<string | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState(false);

  const activeRead = useRef<symbol | null>(null);
  const currentFolder = useRef<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    drawing: DrawingInfo;
  } | null>(null);

  const loadDrawings = useCallback(
    async (refresh = false) => {
      const read = Symbol();
      activeRead.current = read;
      logAction('refresh_drawings');
      setContextMenu(null);
      setError('');
      setLoading(true);
      try {
        // Pin all pages, previews and open commands to the same configured folder.
        const folder =
          (await sidecarCall<string | null>('get_config', { key: 'drawings_path' })) || null;
        if (read !== activeRead.current) return;
        const firstParams = { limit: 500, offset: 0, ...(folder ? { drawings_path: folder } : {}) };
        type DrawingPage = { items: DrawingInfo[]; total: number };
        const cached =
          !refresh && folder ? cacheGet<DrawingPage>('list_drawings', firstParams) : null;
        const first = cached?.fresh
          ? cached.data
          : await sidecarCall<DrawingPage>('list_drawings', firstParams);
        if (read !== activeRead.current) return;
        if (folder && !cached?.fresh) cacheSet('list_drawings', firstParams, first);
        if (currentFolder.current !== folder) setSelectedFilename(null);
        currentFolder.current = folder;
        setDrawingsPath(folder);
        setDrawings(first.items);
        setLoading(false);
        for (let offset = firstParams.limit; offset < first.total; offset += firstParams.limit) {
          const page = await sidecarCall<DrawingPage>('list_drawings', { ...firstParams, offset });
          if (read !== activeRead.current) return;
          setDrawings((prev) => [...prev, ...page.items]);
        }
      } catch (e: unknown) {
        if (read !== activeRead.current) return;
        const message = String(e);
        setError(message.includes('Drawings path not configured') ? 'not_configured' : message);
        setLoading(false);
      }
    },
    [logAction],
  );

  useEffect(() => {
    void loadDrawings();
    const changed = () => void loadDrawings(true);
    window.addEventListener('drawings-path-changed', changed);
    return () => {
      activeRead.current = null;
      window.removeEventListener('drawings-path-changed', changed);
    };
  }, [loadDrawings]);

  // Sync search from URL params (e.g. navigating from Inventory)
  useEffect(() => {
    if (urlSearch && urlSearch !== searchQuery) {
      setSearchQuery(urlSearch);
      setSelectedFilename(null);
    }
  }, [urlSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  // Shortcut listener for Ctrl+F
  useShortcutListeners();

  const filteredDrawings = useMemo(() => {
    let list = drawings;
    if (searchQuery) {
      const matches = compileSearch(searchQuery);
      list = list.filter((d) => matches(d.filename));
    }
    if (filterMode === 'matched') {
      list = list.filter((d) => d.matched);
    } else if (filterMode === 'unmatched') {
      list = list.filter((d) => !d.matched);
    }
    return list;
  }, [drawings, searchQuery, filterMode]);

  const selectedIndex =
    selectedFilename === null
      ? 0
      : filteredDrawings.findIndex((drawing) => drawing.filename === selectedFilename);
  const selectedDrawing = loading ? null : (filteredDrawings[selectedIndex] ?? null);

  // Reset PDF loading state when selection changes
  useEffect(() => {
    if (selectedDrawing?.filename.toLowerCase().endsWith('.pdf')) {
      setPdfLoading(true);
      setPdfError(false);
    } else {
      setPdfLoading(false);
      setPdfError(false);
    }
  }, [drawingsPath, selectedDrawing?.filename]);

  const listParentRef = useRef<HTMLDivElement>(null);

  const ROW_HEIGHT = 36;
  const virtualizer = useVirtualizer({
    count: filteredDrawings.length,
    getScrollElement: () => listParentRef.current ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: 15,
  });

  const handleContextMenu = useCallback((e: React.MouseEvent, drawing: DrawingInfo) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, drawing });
  }, []);

  const contextMenuItems: ContextMenuItem[] = useMemo(() => {
    if (!contextMenu) return [];
    const d = contextMenu.drawing;
    const items: ContextMenuItem[] = [
      {
        label: 'Copy Filename',
        icon: Copy,
        onClick: () => {
          navigator.clipboard.writeText(d.filename);
        },
      },
    ];
    if (d.matched) {
      items.push({
        label: 'Copy Part Number',
        icon: Copy,
        onClick: () => {
          navigator.clipboard.writeText(d.matched_part);
        },
      });
      items.push({
        label: 'View in Inventory',
        icon: Eye,
        onClick: () => {
          navigate(`/inventory?search=${encodeURIComponent(d.matched_part)}`);
        },
      });
    }
    items.push({
      label: 'Open File',
      icon: FileText,
      onClick: async () => {
        if (!drawingsPath) return;
        try {
          await sidecarCall('open_file', { path: `${drawingsPath}\\${d.filename}` });
        } catch {
          /* ignore */
        }
      },
      disabled: !drawingsPath,
    });
    items.push({
      label: 'Open in Explorer',
      icon: FolderOpen,
      onClick: async () => {
        if (!drawingsPath) return;
        try {
          await sidecarCall('open_folder', { path: drawingsPath });
        } catch {
          /* ignore */
        }
      },
      disabled: !drawingsPath,
    });
    return items;
  }, [contextMenu, drawingsPath, navigate]);

  // Not configured empty state
  if (!loading && error === 'not_configured') {
    return (
      <div className="flex flex-col items-center justify-center h-full py-20">
        <FolderOpen size={64} className="text-off mb-4" />
        <h2 className="text-xl font-semibold text-lift mb-2">Choose a drawings folder</h2>
        <p className="text-steel text-sm mb-6 text-center max-w-md">
          Set the Engineering Drawings Path, save it, then close Settings to see the files.
        </p>
        <button
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent('open-admin-panel', { detail: { tab: 'settings' } }),
            )
          }
          className="px-4 py-2 bg-sky text-lift rounded text-sm font-medium cursor-pointer hover:opacity-90"
        >
          Go to Settings
        </button>
      </div>
    );
  }

  // Error state
  if (!loading && error && error !== 'not_configured') {
    return (
      <div className="flex flex-col items-center justify-center h-full py-20">
        <FileText size={64} className="text-error mb-4" />
        <h2 className="text-xl font-semibold text-lift mb-2">Failed to load drawings</h2>
        <p className="text-steel text-sm mb-6 text-center max-w-md">{error}</p>
        <button
          onClick={() => void loadDrawings(true)}
          className="px-4 py-2 bg-sky text-lift rounded text-sm font-medium cursor-pointer hover:opacity-90"
        >
          Retry
        </button>
      </div>
    );
  }

  const matchedCount = drawings.filter((d) => d.matched).length;
  const unmatchedCount = drawings.filter((d) => !d.matched).length;

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        icon={FileText}
        title="Drawing Browser"
        subtitle={
          !loading
            ? `${drawings.length} drawings (${matchedCount} matched, ${unmatchedCount} unmatched)`
            : undefined
        }
        actions={
          <>
            <button
              onClick={() => void loadDrawings(true)}
              disabled={loading}
              className="p-2 rounded hover:bg-surface-3 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              title="Re-scan drawings folder and refresh the list"
              aria-label="Refresh drawings"
            >
              {loading ? (
                <Loading size="sm" icon={RefreshCw} iconClassName="text-steel" />
              ) : (
                <RefreshCw size={16} className="text-steel" />
              )}
            </button>
          </>
        }
      />

      <div className="flex-1 min-h-0">
        <ResizablePane
          storageKey="drawing-browser-split"
          initialLeftWidth={400}
          minLeftWidth={300}
          maxLeftWidth={600}
          left={
            <div className="flex flex-col h-full">
              {/* Search + filter bar */}
              <div className="px-3 py-2 border-b border-surface-3 space-y-2">
                <div className="relative">
                  <Search
                    size={14}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-steel"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setSelectedFilename(null);
                    }}
                    placeholder="Search drawings..."
                    data-search
                    className="w-full pl-8 pr-3 py-1.5 bg-rivet border border-surface-3 text-lift placeholder:text-off rounded text-sm
                           focus:outline-none focus:border-sky"
                    aria-label="Search drawings"
                  />
                </div>
                <div className="flex gap-1">
                  {(['all', 'matched', 'unmatched'] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => {
                        setFilterMode(mode);
                        setSelectedFilename(null);
                      }}
                      className={`px-2 py-0.5 rounded text-xs font-medium cursor-pointer transition-colors ${
                        filterMode === mode ? 'bg-sky/20 text-sky' : 'text-steel hover:bg-surface-3'
                      }`}
                    >
                      {mode === 'all'
                        ? `All (${drawings.length})`
                        : mode === 'matched'
                          ? `Matched (${matchedCount})`
                          : `Unmatched (${unmatchedCount})`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Unmatched warning card */}
              {!loading && unmatchedCount > 0 && (
                <div className="mx-3 mt-2 mb-1 flex items-start gap-2 px-3 py-2 rounded bg-warning/10 border border-warning/20">
                  <AlertTriangle size={14} className="text-warning shrink-0 mt-0.5" />
                  <p className="text-xs text-warning">
                    {unmatchedCount} drawing{unmatchedCount !== 1 ? 's' : ''} couldn&apos;t be
                    matched to a part number &mdash; they won&apos;t be included in production
                    books.
                  </p>
                </div>
              )}

              {/* Drawing list (virtualized for 1500+ items) */}
              <div ref={listParentRef} className="flex-1 overflow-y-auto min-h-0 scroll-shadow">
                {loading ? (
                  <div className="space-y-0.5">
                    {Array.from({ length: 12 }).map((_, i) => (
                      <SkeletonRow key={i} />
                    ))}
                  </div>
                ) : filteredDrawings.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12">
                    <Search size={32} className="text-off mb-3" />
                    <p className="text-sm text-steel">No drawings match your search.</p>
                  </div>
                ) : (
                  <div
                    style={{
                      height: virtualizer.getTotalSize(),
                      position: 'relative',
                    }}
                  >
                    {virtualizer.getVirtualItems().map((vRow) => {
                      const drawing = filteredDrawings[vRow.index];
                      return (
                        <DrawingListRow
                          key={drawing.filename}
                          drawing={drawing}
                          isSelected={vRow.index === selectedIndex}
                          isEven={vRow.index % 2 === 0}
                          vRowStart={vRow.start}
                          rowHeight={ROW_HEIGHT}
                          onSelect={() => setSelectedFilename(drawing.filename)}
                          onContextMenu={handleContextMenu}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          }
          right={
            <div className="flex flex-col h-full">
              {selectedDrawing ? (
                <div className="flex flex-col h-full">
                  {/* Drawing info header */}
                  <div className="p-4 space-y-4 border-b border-surface-3">
                    {/* Drawing icon + filename */}
                    <div className="flex items-start gap-4">
                      <div className="w-12 h-12 bg-surface-2 rounded-lg flex items-center justify-center shrink-0">
                        <FileText size={24} className="text-steel" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h2 className="text-base font-semibold text-lift truncate">
                          {selectedDrawing.filename}
                        </h2>
                        <p className="text-xs text-steel mt-0.5">
                          {formatFileSize(selectedDrawing.file_size)} &middot; Modified{' '}
                          {formatDate(selectedDrawing.modified_date)}
                        </p>
                      </div>
                      <button
                        onClick={() => setShowPreview(!showPreview)}
                        className="p-1.5 rounded hover:bg-surface-3 text-steel hover:text-lift cursor-pointer transition-colors"
                        title={showPreview ? 'Hide preview' : 'Show preview'}
                        aria-label={showPreview ? 'Hide preview' : 'Show preview'}
                      >
                        {showPreview ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>

                    {/* Match status compact */}
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center justify-center w-5 h-5 rounded ${
                          selectedDrawing.matched
                            ? 'bg-success/20 text-success'
                            : 'bg-warning/20 text-warning'
                        }`}
                      >
                        {selectedDrawing.matched ? (
                          <Check size={12} />
                        ) : (
                          <AlertTriangle size={12} />
                        )}
                      </span>
                      {selectedDrawing.matched ? (
                        <span className="text-sm text-lift inline-flex items-center gap-1">
                          <PartTooltip partNumber={selectedDrawing.matched_part}>
                            <CopyableText text={selectedDrawing.matched_part}>
                              <button
                                type="button"
                                className="font-medium text-sky hover:underline cursor-pointer bg-transparent border-none p-0 font-inherit text-inherit text-left"
                                onClick={() =>
                                  navigate(
                                    `/inventory?search=${encodeURIComponent(selectedDrawing.matched_part)}`,
                                  )
                                }
                              >
                                {selectedDrawing.matched_part}
                              </button>
                            </CopyableText>
                          </PartTooltip>
                          {selectedDrawing.part_description && (
                            <span className="text-steel ml-2">
                              {selectedDrawing.part_description}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="text-sm text-warning">No matching part found</span>
                      )}
                    </div>

                    {/* Actions */}
                    <div className="flex gap-2">
                      <button
                        onClick={async () => {
                          try {
                            if (!drawingsPath) {
                              addToast('Configure drawings path in Admin > Settings', 'error');
                              return;
                            }
                            const filePath = `${drawingsPath}\\${selectedDrawing.filename}`;
                            await sidecarCall('open_file', { path: filePath });
                          } catch (err) {
                            addToast(
                              `Failed to open file: ${err instanceof Error ? err.message : String(err)}`,
                              'error',
                            );
                          }
                        }}
                        className="px-3 py-1.5 bg-sky text-lift rounded text-xs font-medium cursor-pointer hover:opacity-90 flex items-center gap-1.5"
                      >
                        <FileText size={12} />
                        Open File
                      </button>
                      <button
                        onClick={async () => {
                          try {
                            if (!drawingsPath) {
                              addToast('Configure drawings path in Admin > Settings', 'error');
                              return;
                            }
                            await sidecarCall('open_folder', { path: drawingsPath });
                          } catch (err) {
                            addToast(
                              `Failed to open folder: ${err instanceof Error ? err.message : String(err)}`,
                              'error',
                            );
                          }
                        }}
                        className="px-3 py-1.5 bg-surface-3 text-lift rounded text-xs font-medium cursor-pointer hover:bg-surface-4 flex items-center gap-1.5 transition-colors"
                      >
                        <FolderOpen size={12} />
                        Open in Explorer
                      </button>
                    </div>
                  </div>

                  {/* PDF Preview area */}
                  {showPreview && (
                    <div className="flex-1 min-h-0 bg-surface-1 relative">
                      {drawingsPath && selectedDrawing.filename.toLowerCase().endsWith('.pdf') ? (
                        <>
                          {pdfLoading && (
                            <div className="absolute inset-0 z-10 bg-surface-1">
                              <Loading size="lg" label="Loading PDF..." iconClassName="text-sky" />
                            </div>
                          )}
                          {pdfError && !pdfLoading && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center z-10 bg-surface-1">
                              <AlertTriangle size={32} className="text-error mb-3" />
                              <p className="text-sm text-error">Failed to load PDF</p>
                              <p className="text-xs text-steel mt-1">
                                The file may be corrupt or inaccessible.
                              </p>
                            </div>
                          )}
                          <iframe
                            key={drawingsPath + '/' + selectedDrawing.filename}
                            src={convertFileSrc(`${drawingsPath}\\${selectedDrawing.filename}`)}
                            className={`w-full h-full border-0 ${pdfLoading || pdfError ? 'invisible' : ''}`}
                            title={`Preview of ${selectedDrawing.filename}`}
                            onLoad={() => {
                              setPdfLoading(false);
                              setPdfError(false);
                            }}
                            onError={() => {
                              setPdfLoading(false);
                              setPdfError(true);
                            }}
                          />
                        </>
                      ) : (
                        <div className="flex flex-col items-center justify-center h-full py-12">
                          <FileText size={48} className="text-off mb-3" />
                          <p className="text-sm text-steel">
                            {selectedDrawing.filename.toLowerCase().endsWith('.pdf')
                              ? 'Configure drawings path to enable preview'
                              : 'Preview available for PDF files only'}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center py-20">
                  <FileText size={48} className="text-off mb-3" />
                  <p className="text-sm text-steel">
                    {filteredDrawings.length === 0
                      ? 'No drawings to display'
                      : 'Select a drawing from the list'}
                  </p>
                </div>
              )}
            </div>
          }
        />
      </div>

      {/* Context menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenuItems}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
