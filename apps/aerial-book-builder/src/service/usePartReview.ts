import { useEffect, useState } from 'react';
import type {
  PartDecision,
  PartEvidence,
  PartReviewResult,
  ReadPartReview,
} from './generated/types.gen';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { quantityReview } from './partReviewState';

function initial(review: PartEvidence): PartDecision {
  return {
    digest: review.digest,
    confirmed: review.confirmed ?? [],
    distinction: review.distinction ?? '',
    resolution: review.resolution ?? '',
  };
}

export function usePartReview(
  authority: Parameters<typeof readBomWorkspace>[0],
  query: ReadPartReview | undefined,
  saved?: PartEvidence | null,
  requireDecision = false,
) {
  const key = query && JSON.stringify(query);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{
    key: string;
    attempt: number;
    result?: PartReviewResult;
    error?: string;
  }>();
  const [edit, setEdit] = useState<PartDecision>();
  useEffect(() => {
    if (!key) return;
    const task = new AbortController();
    const request = JSON.parse(key) as ReadPartReview;
    const timer = window.setTimeout(() => {
      void readBomWorkspace(authority, request, task.signal)
        .then((result) => {
          if (result.part_number !== request.part_number || !result.review?.digest)
            throw new Error('The part comparison did not match. Refresh to check this part.');
          if (!task.signal.aborted) setResponse({ key, attempt, result });
        })
        .catch((e: unknown) => {
          if (!task.signal.aborted)
            setResponse({
              key,
              attempt,
              error: e instanceof Error ? e.message : 'Could not compare this part.',
            });
        });
    }, 250);
    return () => {
      task.abort();
      window.clearTimeout(timer);
    };
  }, [authority, key, attempt]);
  const current =
    response && response.key === key && response.attempt === attempt ? response : undefined;
  const review = current?.result?.review;
  const previous = saved && saved.digest === review?.digest ? initial(saved) : undefined;
  const decision =
    review && (review.total_matches || review.impacts.length || requireDecision || previous)
      ? edit?.digest === review.digest
        ? edit
        : (previous ?? initial(review))
      : undefined;
  const distinct = !review?.total_matches || !!decision?.distinction?.trim();
  const resolved = !review || quantityReview(review, decision).resolved;
  return {
    result: current?.result,
    error: current?.error,
    loading: !!key && !current,
    ready: !key || (!!review && distinct),
    resolved,
    changed:
      !!review && ((!!saved && !previous) || JSON.stringify(previous) !== JSON.stringify(decision)),
    decision,
    setDecision: setEdit,
    refresh: () => setAttempt((n) => n + 1),
  };
}
