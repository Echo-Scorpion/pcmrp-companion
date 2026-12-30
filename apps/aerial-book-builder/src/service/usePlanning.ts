import { useSessionWork } from './sessionWork';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { InventorySession } from './inventorySession';
import type {
  RestrictedBooking,
  ScheduleDemand,
  ScheduleDraft,
  ScheduleListResult,
  ScheduleRecord,
  ScheduleRun,
  ScheduleSearch,
  ScheduleSourcePage,
} from './generated/types.gen';
import {
  UnconfirmedPlanningChange,
  type PlanningChange,
  type PlanningClient,
} from './scheduleClient';
import { choiceDraft, planStatus, verified } from './planningDraft';

type PendingOpen = { id: string; revision?: string; offset?: number };
type Page = 'materials' | 'centers' | 'changes' | 'review' | 'releases';
type Selection = NonNullable<ReturnType<InventorySession['getSource']>>;
export type PlannerProps = {
  active: boolean;
  session: InventorySession;
  client: PlanningClient;
  source: Selection;
};
function message(error: unknown) {
  return error instanceof Error ? error.message : 'Planning could not be loaded. Try Refresh.';
}

function useBrowse({ active, client, source }: PlannerProps, epoch: number) {
  const [find, search] = useState<ScheduleSearch>({});
  const [saved, showSaved] = useState(false);
  const [offset, go] = useState(0);
  const { generation_id, policy_revision } = source;
  const request = useMemo(
    () => ({ active, client, generation_id, policy_revision, find, saved, offset, epoch }),
    [active, client, generation_id, policy_revision, find, saved, offset, epoch],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    page?: ScheduleSourcePage;
    list?: ScheduleListResult;
    error?: string;
  }>();
  useEffect(() => {
    if (!request.active) return;
    const controller = new AbortController();
    async function load() {
      try {
        if (request.saved) {
          const list = await request.client.list(request.offset, controller.signal);
          if (!controller.signal.aborted) setResult({ request, list });
        } else {
          const page = await request.client.sources(request.find, controller.signal);
          if (controller.signal.aborted) return;
          if (
            page.generation_id !== request.generation_id ||
            page.policy_revision !== request.policy_revision
          ) {
            throw new Error('Inventory changed. Refresh to use the new selection.');
          }
          setResult({ request, page });
        }
      } catch (error) {
        if (!controller.signal.aborted) setResult({ request, error: message(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [request]);
  return {
    saved,
    showSaved,
    go,
    offset,
    find,
    search,
    result: result?.request === request ? result : undefined,
  };
}

export function usePlanning(props: PlannerProps) {
  const { session, source, client } = props;
  const [epoch, setEpoch] = useState(0);
  const browse = useBrowse(props, epoch);
  const [draft, setDraft] = useState<ScheduleDraft>({ demand_ids: [] });
  const [selected, setSelected] = useState<ScheduleDemand[]>([]);
  const [run, setRun] = useState<ScheduleRun>();
  const [record, setRecord] = useState<ScheduleRecord>();
  const [capacityChanged, setCapacityChanged] = useState(false);
  const [panel, setPanel] = useState<Page>('materials');
  const [focusId, setFocusId] = useState<string>();
  const [historyOffset, setHistoryOffset] = useState(0);
  const [name, rename] = useState(''),
    [reason, explain] = useState('');
  const [problem, setProblem] = useState(''),
    [notice, setNotice] = useState('');
  const [pending, setPending] = useState('');
  const [discard, setDiscard] = useState<PendingOpen | 'reset'>();
  const [committed, setCommitted] = useState<PendingOpen>();
  const action = useRef<AbortController | null>(null);
  useEffect(() => () => action.current?.abort(), []);

  const dirty = !!run && draft !== run.draft;
  const changed =
    !!run &&
    (run.generation_id !== source.generation_id || run.policy_revision !== source.policy_revision);
  const retained = !!record && run === record.run;
  const stale = changed || capacityChanged || (retained && record.stale);
  const unconfirmed =
    source.freshness.offline || !!(source.source_check && !verified(source.source_check));
  const canSave = !!run && !dirty && !stale && !committed && !problem && !source.freshness.offline;
  const canDecide =
    !!record &&
    retained &&
    !dirty &&
    !committed &&
    !problem &&
    (record.entry.action === 'firm' || (!stale && !unconfirmed));
  const unsaved =
    !!reason || name !== (record?.entry.name ?? '') || dirty || (!retained && selected.length > 0);
  useSessionWork('planning', unsaved && !committed ? 'draft' : null);
  function update(next: ScheduleDraft) {
    setDraft(next);
    setNotice('');
    setProblem('');
  }
  function choose(row: ScheduleDemand) {
    const next = choiceDraft(draft, row, run?.projection.lines ?? []);
    update(next);
    setSelected(
      next.demand_ids.includes(row.demand_id)
        ? [...selected, row]
        : selected.filter((s) => s.demand_id !== row.demand_id),
    );
    if (!next.demand_ids.length) {
      setRun(undefined);
      setPanel('materials');
    }
  }
  function inspect(id: string) {
    setFocusId(id);
    setPanel('materials');
  }
  async function perform(label: string, task: (signal: AbortSignal) => Promise<void>) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setPending(label);
    setProblem('');
    setNotice('');
    try {
      await task(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof UnconfirmedPlanningChange) setNotice(error.message);
        else setProblem(message(error));
      }
    } finally {
      if (!controller.signal.aborted) setPending('');
      action.current = null;
    }
  }
  function compare() {
    void perform('Comparing dates…', async (signal) => {
      const next = await client.preview(source, draft, signal);
      signal.throwIfAborted();
      setRun(next);
      setCapacityChanged(false);
      setDraft(next.draft);
      setSelected(next.projection.sources);
      setNotice('Comparison ready');
    });
  }
  function refresh() {
    void perform('Refreshing demand…', async (signal) => {
      const ok = await session.refreshForPlanning();
      signal.throwIfAborted();
      setEpoch((n) => n + 1);
      if (!ok) throw new Error('Could not refresh Inventory. Check the connection.');
      if (run)
        setNotice('Rerun the comparison to include updated receipts, releases and capacity.');
    });
  }
  async function load({ id, revision, offset = 0 }: PendingOpen, signal: AbortSignal) {
    const next = await client.open(id, signal, revision, offset);
    signal.throwIfAborted();
    setRecord(next);
    setCapacityChanged(false);
    setRun(next.run);
    setDraft(next.run.draft);
    setSelected(next.run.projection.sources);
    setHistoryOffset(offset);
    setPanel('review');
    setFocusId(undefined);
    setCommitted(undefined);
    rename(next.entry.name);
    explain('');
  }
  function replace(target: PendingOpen | 'reset') {
    setDiscard(undefined);
    if (target !== 'reset') {
      void perform('Opening scenario…', (signal) => load(target, signal));
      return;
    }
    setDraft({ demand_ids: [] });
    setSelected([]);
    setRecord(undefined);
    setCapacityChanged(false);
    setRun(undefined);
    setPanel('materials');
    setFocusId(undefined);
    setCommitted(undefined);
    setProblem('');
    setNotice('');
    rename('');
    explain('');
    browse.showSaved(false);
  }
  function request(target: PendingOpen | 'reset') {
    if (unsaved && !committed) setDiscard(target);
    else replace(target);
  }
  function open(id: string, revision?: string, offset?: number) {
    request({ id, revision, offset });
  }
  function submit(change: PlanningChange) {
    if (change.action === 'save' ? !canSave : !canDecide) return;
    void perform('Recording decision…', async (signal) => {
      const receipt = await client.change(change, signal);
      signal.throwIfAborted();
      const target = { id: receipt.scenario_id, revision: receipt.revision };
      setCommitted(target);
      setNotice(planStatus[receipt.action] + ' recorded · Revision ' + receipt.revision);
      setEpoch((n) => n + 1);
      await load(target, signal);
    });
  }
  function withdrawRestricted(booking: RestrictedBooking, reason: string) {
    const list = browse.result?.list;
    if (!list?.restricted?.includes(booking) || !reason.trim()) return;
    void perform('Withdrawing booking…', async (signal) => {
      const receipt = await client.change(
        {
          action: 'withdraw',
          scenario_id: booking.scenario_id,
          expected_revision: booking.revision,
          reason: reason.trim(),
        },
        signal,
      );
      signal.throwIfAborted();
      // The withdrawal grants no right to open its linked snapshot.
      setNotice('Booking withdrawn · Revision ' + receipt.revision);
      setCapacityChanged(!!run);
      browse.go(0);
      setEpoch((n) => n + 1);
    });
  }
  return {
    browse,
    draft,
    selected,
    run,
    record,
    problem,
    notice,
    committed,
    dirty,
    stale,
    pending,
    unconfirmed,
    canSave,
    canDecide,
    historyOffset,
    panel,
    setPanel,
    focusId,
    inspect,
    name,
    reason,
    rename,
    explain,
    submit,
    withdrawRestricted,
    open,
    request,
    discard,
    setDiscard,
    replace,
    update,
    choose,
    compare,
    refresh,
  };
}
