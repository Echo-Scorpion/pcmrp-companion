import { useCallback, useEffect, useState } from 'react';
import { reviewDrawing, type DrawingAuthority } from './drawingReviewClient';
import { validIndividualPart } from './individualIdentity';
import type { DrawingReviewResult } from './generated/types.gen';

export function useDrawingReview(
  owner: DrawingAuthority,
  part: string,
  active: boolean,
  publishedOnly: boolean,
) {
  const [visit, setVisit] = useState(0);
  const [visible, setVisible] = useState(!document.hidden);
  const [read, setRead] = useState<{ part: string; visit: number; result?: DrawingReviewResult }>();
  const { context, onAccessLost } = owner;
  useEffect(() => {
    const visibility = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
  const enabled = active && visible && validIndividualPart(part);
  useEffect(() => {
    if (!enabled) return;
    const stop = new AbortController();
    void reviewDrawing({ context, onAccessLost }, part, stop.signal, publishedOnly).then(
      (result) => {
        if (!stop.signal.aborted) setRead({ part, visit, result });
      },
      () => {
        if (!stop.signal.aborted) setRead({ part, visit });
      },
    );
    return () => {
      stop.abort();
      setRead(undefined);
    };
  }, [context, onAccessLost, part, visit, enabled, publishedOnly]);
  const current = enabled && read?.part === part && read.visit === visit ? read : undefined;
  return {
    result: current?.result,
    loading: enabled && !current,
    failed: !!current && !current.result,
    refresh: useCallback(() => setVisit((value) => value + 1), []),
  };
}
