import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { OrderNavigation } from './purchaseNavigation';
import { useSessionWork } from './sessionWork';
import { saveOrder, type BuyerIdentity } from './purchaseClient';
import { currentReply, quoteAward, reviewAward, today } from './purchaseProjection';
import { compareQuoteLine } from './quoteComparison';
import type { QuoteDetail, QuoteReply } from './generated/types.gen';

export function useQuoteAward(
  authority: BuyerIdentity,
  request: QuoteDetail,
  active: boolean,
  prepare: boolean,
  editing: boolean,
) {
  const open = useContext(OrderNavigation);
  const [chosen, setChosen] = useState<QuoteReply[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const confirmWork = useSessionWork(
    'quotes',
    pending ? 'pending' : chosen.length ? 'draft' : null,
  );
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    if (!active) task.current?.abort();
  }, [active]);
  const date = today();
  const comparisons = useMemo(
    () =>
      new Map(
        request.lines.map((line) => [line.part_number, compareQuoteLine(request, line, date)]),
      ),
    [request, date],
  );
  const { available, selected, changedParts, included, assigned } = reviewAward(
    request.replies,
    chosen,
    date,
  );
  // Add comparable local bids only for parts the buyer has not already assigned.
  const best = available.filter(
    (reply) =>
      !assigned.has(reply.part_number) && comparisons.get(reply.part_number)?.lowest === reply,
  );
  const locked = pending || editing || !active;
  const draftLocked = locked || changedParts.length > 0;
  function toggle(reply: QuoteReply) {
    if (locked) return;
    const rest = chosen.filter((item) => item.part_number !== reply.part_number);
    setChosen(included(reply) ? rest : [...rest, reply]);
    setError('');
  }
  function selectBest() {
    if (locked) return;
    setChosen([...chosen, ...best]);
    setError('');
  }
  async function start(lines: QuoteReply[]) {
    if (!prepare || !open || draftLocked || task.current || !lines.length) return;
    if (chosen.length && lines.some((line) => !selected.includes(line))) return;
    // The dialog can stay open past a quote's last valid day.
    if (lines.some((line) => !currentReply(line))) {
      setError('A price has expired. Review the latest replies before creating a draft.');
      return;
    }
    const requestTask = new AbortController();
    task.current = requestTask;
    setPending(true);
    setError('');
    try {
      const result = await saveOrder(authority, quoteAward(request, lines), requestTask.signal);
      if (!requestTask.signal.aborted) {
        confirmWork?.('purchase-orders');
        setChosen(selected.filter((item) => !lines.includes(item)));
        open({ orderId: result.order.order_id });
      }
    } catch (reason) {
      if (!requestTask.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Could not open the draft.');
    } finally {
      if (task.current === requestTask) {
        task.current = null;
        setPending(false);
      }
    }
  }
  return {
    open,
    comparisons,
    canAward: prepare && !!open,
    toggle,
    included,
    start,
    selected,
    changedParts,
    draftLocked,
    removeChanged: () => {
      setChosen(selected);
      setError('');
    },
    available,
    error,
    locked,
    editing,
    selectBest,
    clear: () => {
      setChosen([]);
      setError('');
    },
    hasBest: best.length > 0,
  };
}
