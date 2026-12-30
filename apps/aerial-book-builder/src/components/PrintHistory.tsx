import { useState, useEffect, useCallback, useRef } from 'react';
import { X, Printer, CheckCircle, AlertCircle, Clock, Loader2, RotateCw } from 'lucide-react';
import { Loading } from './Loading';
import { sidecarCall } from '../hooks/useSidecar';
import { useToast } from '../hooks/useToast';
import { useCurrentUser } from '../hooks/useCurrentUser';
import type { BookCancellationResult, JobInfo, ProductionDocumentJobActionResult } from '../types';
import { PRINT_STATUS_HEX } from '../lib/statusColors';
import { parseJobTimestamp } from '../lib/jobTime';

interface PrintHistoryProps {
  open: boolean;
  onClose: () => void;
}

const STATUS_ICON: Record<string, typeof CheckCircle> = {
  completed: CheckCircle,
  failed: AlertCircle,
  running: Loader2,
  pending: Clock,
  cancelled: X,
};

const STATUS_CONFIG: Record<string, { color: string; icon: typeof CheckCircle }> =
  Object.fromEntries(
    Object.entries(PRINT_STATUS_HEX).map(([k, hex]) => [
      k,
      { color: hex, icon: STATUS_ICON[k] ?? Clock },
    ]),
  );

const TYPE_CONFIG: Record<string, { label: string; icon: typeof Printer }> = {
  print_document: { label: 'Print', icon: Printer },
};

function formatJobTime(iso: string): string {
  try {
    const d = parseJobTimestamp(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function parseRecord(value: JobInfo['data'] | JobInfo['result']): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseJobData(value: JobInfo['data']): string {
  const data = parseRecord(value);
  if (typeof data.document_name === 'string') return data.document_name;
  if (typeof data.part_number === 'string') return data.part_number;
  if (typeof data.aerial_id === 'string') return data.aerial_id;
  if (Array.isArray(data.aerials)) {
    return data.aerials.length <= 3
      ? data.aerials.join(', ')
      : `${data.aerials.slice(0, 2).join(', ')} +${data.aerials.length - 2}`;
  }
  const path = typeof data.pdf_path === 'string' ? data.pdf_path : data.path;
  return typeof path === 'string' ? (path.split(/[\\/]/).pop() ?? path) : '';
}

function extractJobError(job: JobInfo): string | null {
  const result = parseRecord(job.result);
  if (typeof result.error !== 'string') return null;
  if (result.submission_state !== 'unknown') return result.error;
  const spoolDetail =
    typeof result.spool_job_id === 'number' ? ` (spool job ${result.spool_job_id})` : '';
  return `${result.error} Check the printer queue${spoolDetail} before reprinting.`;
}

function isUncertainSubmission(job: JobInfo): boolean {
  const result = parseRecord(job.result);
  return (
    job.status === 'failed' && result.submission_state === 'unknown' && result.retry_safe === false
  );
}

export function PrintHistory({ open: isOpen, onClose }: PrintHistoryProps) {
  const [jobs, setJobs] = useState<JobInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reprintingId, setReprintingId] = useState<number | null>(null);
  const [actionJobId, setActionJobId] = useState<number | null>(null);
  const [cancellingBookId, setCancellingBookId] = useState<number | null>(null);
  const [historyLimit, setHistoryLimit] = useState(15);
  const [focusedBookId, setFocusedBookId] = useState<number | null>(null);
  const reprintIdempotencyKeys = useRef<Record<number, string>>({});
  const { addToast } = useToast();
  const { currentUser } = useCurrentUser();
  const requestedBy = currentUser?.display_name ?? currentUser?.id ?? 'unknown_user';

  const loadCurrentJobs = useCallback(async () => {
    if (focusedBookId !== null) {
      const delivery = await sidecarCall<BookCancellationResult>(
        'get_production_document_delivery',
        {
          delivery_id: focusedBookId,
        },
      );
      if (!delivery.print_jobs) throw new Error(delivery.message || 'Book history is unavailable.');
      return [...delivery.print_jobs].sort((left, right) => right.id - left.id);
    }
    return sidecarCall<JobInfo[]>('list_print_jobs', { limit: historyLimit });
  }, [focusedBookId, historyLimit]);

  const handleReprint = useCallback(
    async (job: JobInfo) => {
      const uncertainSubmission = isUncertainSubmission(job);
      if (
        uncertainSubmission &&
        !window.confirm(
          'Check the printer queue for this job first. Continue only if an explicit reprint is needed.',
        )
      ) {
        return;
      }
      setReprintingId(job.id);
      try {
        const idempotencyKey = reprintIdempotencyKeys.current[job.id] ?? crypto.randomUUID();
        reprintIdempotencyKeys.current[job.id] = idempotencyKey;
        const result = await sidecarCall<ProductionDocumentJobActionResult>(
          'reprint_production_document_job',
          {
            job_id: job.id,
            idempotency_key: idempotencyKey,
            requested_by: requestedBy,
            confirmed_after_queue_check: uncertainSubmission,
          },
        );
        if (result.status === 'failed' || result.status === 'cancelled') {
          delete reprintIdempotencyKeys.current[job.id];
          throw new Error(
            result.message || 'The existing attempt needs attention. Use its Print History entry.',
          );
        }
        delete reprintIdempotencyKeys.current[job.id];
        addToast({
          type: 'success',
          message: result.replayed
            ? 'Existing print attempt retained; no duplicate was queued.'
            : job.status === 'cancelled'
              ? 'Cancelled group queued using its retained PDF.'
              : 'Reprint queued as a new audited print job.',
        });
        try {
          setJobs(await loadCurrentJobs());
        } catch {
          setError(
            'The print attempt is recorded, but history could not refresh. It will retry automatically.',
          );
        }
      } catch (err) {
        addToast({
          type: 'error',
          message: `Reprint failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setReprintingId(null);
      }
    },
    [addToast, requestedBy, loadCurrentJobs],
  );

  const handleRetry = useCallback(
    async (job: JobInfo) => {
      setActionJobId(job.id);
      try {
        const result = await sidecarCall<ProductionDocumentJobActionResult>(
          'retry_production_document_job',
          { job_id: job.id, requested_by: requestedBy },
        );
        if (!result.retry_allowed) {
          throw new Error(result.message || 'This print job cannot be retried safely.');
        }
        setJobs((current) =>
          current.map((item) =>
            item.id === job.id
              ? {
                  ...item,
                  status: result.status,
                  retry_count: result.retry_count ?? item.retry_count,
                  result: null,
                }
              : item,
          ),
        );
        addToast({ type: 'success', message: 'Retry queued using the original print job.' });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Retry blocked: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setActionJobId(null);
      }
    },
    [addToast, requestedBy],
  );

  const handleCancel = useCallback(
    async (job: JobInfo) => {
      setActionJobId(job.id);
      try {
        const result = await sidecarCall<ProductionDocumentJobActionResult>(
          'cancel_production_document_job',
          { job_id: job.id, requested_by: requestedBy },
        );
        if (result.status !== 'cancelled') {
          throw new Error(result.message || 'The print job could not be cancelled.');
        }
        setJobs((current) =>
          current.map((item) => (item.id === job.id ? { ...item, status: 'cancelled' } : item)),
        );
        addToast({ type: 'info', message: 'Pending print job cancelled.' });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Cancel failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setActionJobId(null);
      }
    },
    [addToast, requestedBy],
  );

  const handleCancelBook = useCallback(
    async (deliveryId: number) => {
      setCancellingBookId(deliveryId);
      try {
        const result = await sidecarCall<BookCancellationResult>(
          'cancel_production_book_remaining',
          {
            delivery_id: deliveryId,
            requested_by: requestedBy,
          },
        );
        if (!result.job_summary || !result.print_jobs) {
          throw new Error(result.message || 'The remaining Book groups could not be cancelled.');
        }
        setFocusedBookId(deliveryId);
        setJobs([...result.print_jobs].sort((left, right) => right.id - left.id));
        const counts = result.job_summary;
        addToast({
          type: 'info',
          message: `${counts.cancelled} groups cancelled; ${counts.completed} submitted to Windows; ${counts.running} in progress; ${counts.failed} need attention. PDFs and history are retained.`,
        });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Cancel remaining failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setCancellingBookId(null);
      }
    },
    [addToast, requestedBy],
  );

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    async function loadJobs() {
      try {
        const result = await loadCurrentJobs();
        if (!cancelled) {
          setJobs(result);
          setError('');
        }
      } catch (e) {
        if (!cancelled) {
          setError(`Failed to load jobs: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (!cancelled) setLoading(false);
    }

    queueMicrotask(() => setLoading(true));
    loadJobs();

    let interval: ReturnType<typeof setInterval> | null = null;

    const startInterval = () => {
      if (interval) clearInterval(interval);
      interval = setInterval(() => {
        if (document.visibilityState === 'visible') loadJobs();
      }, 5000);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        loadJobs();
        startInterval();
      } else {
        if (interval) clearInterval(interval);
        interval = null;
      }
    };

    startInterval();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      if (interval) clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isOpen, loadCurrentJobs]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <>
      {/* Overlay */}
      <div
        className="fixed inset-0 bg-black/50 z-40"
        role="button"
        tabIndex={0}
        aria-label="Close print history"
        onClick={onClose}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onClose();
          }
        }}
      />

      {/* Panel */}
      <div
        className="fixed top-0 right-0 h-full w-[360px] bg-surface-2 z-50
                   flex flex-col animate-slide-in-right shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-surface-3">
          <h2 className="text-sm font-semibold text-lift uppercase tracking-wide">Print History</h2>
          <button
            onClick={onClose}
            className="p-1 text-steel hover:text-lift cursor-pointer rounded
                       hover:bg-surface-3 transition-colors duration-150"
            aria-label="Close print history"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-3">
          {focusedBookId !== null && (
            <div className="flex items-center justify-between pb-3 text-xs text-steel">
              <span>All groups and attempts for Book {focusedBookId}</span>
              <button className="text-sky cursor-pointer" onClick={() => setFocusedBookId(null)}>
                Recent history
              </button>
            </div>
          )}
          {loading && (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 5 }, (_, i) => (
                <div
                  key={`skeleton-${i}`}
                  className="flex items-center gap-3 px-3 py-3 rounded bg-surface-3"
                >
                  <div className="w-5 h-5 bg-surface-4 rounded animate-pulse" />
                  <div className="flex-1">
                    <div className="h-3.5 bg-surface-4 rounded w-3/4 mb-1.5 animate-pulse" />
                    <div className="h-3 bg-surface-4 rounded w-1/2 animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {error && <p className="text-xs text-error px-4 py-2">{error}</p>}

          {!loading && !error && jobs.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 gap-2">
              <Printer size={32} className="text-surface-3" />
              <p className="text-sm text-steel">No print history yet.</p>
            </div>
          )}

          {!loading && jobs.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {jobs.map((job, index) => {
                const statusCfg = STATUS_CONFIG[job.status] ?? STATUS_CONFIG.pending;
                const typeCfg = TYPE_CONFIG[job.type] ?? { label: job.type, icon: Printer };
                const StatusIcon = statusCfg.icon;
                const detail = parseJobData(job.data);
                const jobError = extractJobError(job);
                const uncertainSubmission = isUncertainSubmission(job);
                const isBook =
                  parseRecord(job.data).document_type === 'full_production_book' &&
                  !!job.parent_job_id;
                const firstBookRow =
                  isBook &&
                  !jobs
                    .slice(0, index)
                    .some((earlier) => earlier.parent_job_id === job.parent_job_id);
                const resumed = jobs.some(
                  (other) => parseRecord(other.data).supersedes_job_id === job.id,
                );
                const cancelledBookGroup = isBook && job.status === 'cancelled' && !resumed;

                return (
                  <div
                    key={job.id}
                    className="flex flex-wrap items-start gap-3 px-3 py-2.5 rounded bg-surface-3
                               hover:bg-surface-4 transition-colors duration-150"
                  >
                    {firstBookRow && (
                      <div className="basis-full border-b border-surface-4 pb-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-lift">
                            Book {job.parent_job_id}
                          </span>
                          {focusedBookId === null && (
                            <button
                              className="text-xs text-sky cursor-pointer"
                              onClick={() => setFocusedBookId(job.parent_job_id!)}
                            >
                              All groups
                            </button>
                          )}
                          <button
                            className="text-xs text-steel hover:text-error cursor-pointer disabled:opacity-40"
                            disabled={cancellingBookId !== null}
                            onClick={() => handleCancelBook(job.parent_job_id!)}
                          >
                            {cancellingBookId === job.parent_job_id
                              ? 'Cancelling…'
                              : 'Cancel remaining'}
                          </button>
                        </div>
                        <p className="text-[10px] text-steel mt-1">
                          Stops pending groups. A group being sent will finish.
                        </p>
                      </div>
                    )}
                    {/* Status icon */}
                    {job.status === 'running' ? (
                      <Loading size="sm" icon={StatusIcon} iconClassName="mt-0.5 shrink-0" />
                    ) : (
                      <StatusIcon
                        size={14}
                        className="mt-0.5 shrink-0"
                        style={{ color: statusCfg.color }}
                      />
                    )}

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-lift">{typeCfg.label}</span>
                        <span
                          className="inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                          style={{
                            backgroundColor: `${statusCfg.color}33`,
                            color: statusCfg.color,
                          }}
                        >
                          {job.status}
                        </span>
                      </div>
                      {detail && <p className="text-xs text-steel truncate mt-0.5">{detail}</p>}
                      {jobError && <p className="text-[10px] text-error mt-0.5">{jobError}</p>}
                      <p className="text-[10px] text-steel/60 mt-0.5">
                        {formatJobTime(job.created_at)}
                        {job.retry_count > 0 && ` (retry ${job.retry_count}/${job.max_retries})`}
                      </p>
                    </div>

                    {/* Explicit reprint after completion or a confirmed uncertain submission. */}
                    {(job.status === 'completed' || uncertainSubmission || cancelledBookGroup) && (
                      <button
                        onClick={() => handleReprint(job)}
                        disabled={reprintingId === job.id}
                        className="shrink-0 p-1.5 text-steel hover:text-sky rounded
                                   hover:bg-surface-4 transition-colors duration-150
                                   disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        title={
                          cancelledBookGroup
                            ? 'Print cancelled group using retained PDF'
                            : uncertainSubmission
                              ? 'Reprint after checking printer queue'
                              : 'Reprint'
                        }
                        aria-label={
                          cancelledBookGroup ? 'Print cancelled group' : `Reprint ${typeCfg.label}`
                        }
                      >
                        {reprintingId === job.id ? (
                          <Loading size="sm" icon={RotateCw} />
                        ) : cancelledBookGroup ? (
                          <span className="text-[10px]">Print group</span>
                        ) : (
                          <RotateCw size={12} />
                        )}
                      </button>
                    )}
                    {job.status === 'failed' && !uncertainSubmission && (
                      <button
                        onClick={() => handleRetry(job)}
                        disabled={actionJobId === job.id}
                        className="shrink-0 p-1.5 text-steel hover:text-sky rounded
                                   hover:bg-surface-4 transition-colors duration-150
                                   disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        title="Retry failed print job"
                        aria-label={`Retry ${typeCfg.label}`}
                      >
                        {actionJobId === job.id ? (
                          <Loading size="sm" icon={RotateCw} />
                        ) : (
                          <RotateCw size={12} />
                        )}
                      </button>
                    )}
                    {job.status === 'pending' && (
                      <button
                        onClick={() => handleCancel(job)}
                        disabled={actionJobId === job.id}
                        className="shrink-0 p-1.5 text-steel hover:text-error rounded
                                   hover:bg-surface-4 transition-colors duration-150
                                   disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        title="Cancel pending print job"
                        aria-label={`Cancel ${typeCfg.label}`}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {!loading && focusedBookId === null && jobs.length >= historyLimit && (
            <button
              className="w-full py-3 text-xs text-sky cursor-pointer"
              onClick={() => setHistoryLimit((current) => current + 15)}
            >
              Show older history
            </button>
          )}
        </div>
      </div>
    </>
  );
}
