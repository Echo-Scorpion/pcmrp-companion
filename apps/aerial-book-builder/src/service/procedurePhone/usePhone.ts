import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ProcedureContent, SopCaptureRow, SopCaptureView } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import { videoLength, type SopFiles } from '../procedureMediaStudio/attachments';
import { destination, planImport, type Plan, type Source } from './destination';
import { checkStatus, offer, readPacket, type Target } from './read';
import { reviewedRows, type Wording } from './wording';

type Pair = Target & { qr: string[] };
export type Packet = {
  rows: SopCaptureRow[];
  files: SopFiles;
  edits?: Partial<Record<number, Wording>>;
};
export type PhoneProps = {
  owner: LeanOwner;
  disabled: boolean;
  source: Source;
  draft: ProcedureContent;
} & (
  | { stepAt: number; apply: (plan: Plan) => void; openSaved?: never }
  | { openSaved: (revision: string) => void; stepAt?: never; apply?: never }
);
type Visit = PhoneProps & { close: () => void };
type State = 'waiting' | 'sending' | 'ready';

async function playable(files: SopFiles, signal: AbortSignal) {
  try {
    for (const file of Object.values(files)) {
      signal.throwIfAborted();
      if (file.type.startsWith('video/')) await videoLength(file, signal);
      else (await createImageBitmap(file)).close();
    }
  } catch {
    signal.throwIfAborted();
    throw new UiFailure(
      'This file is incomplete or unreadable. Attach a supported file and save again.',
    );
  }
}

export function usePhone({ owner, source, draft, disabled, apply, close, openSaved }: Visit) {
  const task = useLeanTask();
  const [pair, setPair] = useState<Pair>();
  const [state, setState] = useState<State>();
  const [packet, setPacket] = useState<Packet>();
  const [unavailable, setUnavailable] = useState(false);
  const [added, setAdded] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [progress, setProgress] = useState('');
  const [remaining, setRemaining] = useState<number>();
  const until = useRef(0);
  const turn = useRef(0);
  const [original] = useState({ draft, source });
  const stale =
    disabled ||
    draft !== original.draft ||
    source.binding !== original.source.binding ||
    source.revision !== original.source.revision ||
    source.status !== original.source.status;

  function hide() {
    turn.current++;
    setState(undefined);
    setPacket(undefined);
    setProgress('');
  }
  useLayoutEffect(() => {
    function hidden() {
      if (document.hidden) hide();
    }
    window.addEventListener('blur', hide);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('blur', hide);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  useLayoutEffect(() => {
    turn.current++;
  }, [stale]);
  useEffect(() => {
    if (!pair) return;
    const timer = window.setInterval(() => {
      if (!until.current) return;
      const left = Math.max(0, Math.ceil((until.current - Date.now()) / 1000));
      if (!left) {
        hide();
        clearInterval(timer);
      }
      setRemaining(left);
    }, 1000);
    return () => clearInterval(timer);
  }, [pair]);

  function checkVisit(current: number, signal: AbortSignal) {
    signal.throwIfAborted();
    if (
      disabled ||
      stale ||
      !owner.valid() ||
      !owner.supervise ||
      document.hidden ||
      turn.current !== current ||
      (until.current && Date.now() >= until.current)
    )
      throw new UiFailure('The phone destination changed. Close this code and start again.');
  }

  async function status(target: Target, current: number, signal: AbortSignal) {
    checkVisit(current, signal);
    const start = Date.now();
    const view = checkStatus(
      target,
      await lean.sopCapture(owner, { scope: target.scope, pair_id: target.pair_id }, signal),
    );
    const deadline = start + view.remaining_seconds! * 1000;
    until.current = until.current ? Math.min(until.current, deadline) : deadline;
    checkVisit(current, signal);
    setRemaining(Math.ceil((until.current - Date.now()) / 1000));
    return view;
  }

  function check(at: number | null) {
    if (added) return;
    hide();
    const current = turn.current;
    void task.run(async (signal) => {
      checkVisit(current, signal);
      let issued = pair;
      if (!issued) {
        const scope = await destination(draft, source, at, !!openSaved);
        checkVisit(current, signal);
        const offered = offer(await lean.sopCapture(owner, { scope }, signal));
        checkVisit(current, signal);
        if (!offered) {
          setUnavailable(true);
          return;
        }
        const { pair_id, ticket_sha256, qr } = offered;
        await lean.sopPair(owner, { scope, pair_id, action: 'open', ticket_sha256 }, signal);
        issued = { scope, pair_id, qr };
        setPair(issued);
      }
      // Only the typed target goes back over the bridge. The QR remains private to this visit.
      const target = { scope: issued.scope, pair_id: issued.pair_id };
      const view = await status(target, current, signal);
      if (openSaved && view.saved_revision) setSaved(view.saved_revision);
      if (view.state === 'ready' && view.rows) {
        const files = await readPacket(
          target,
          view,
          (query, signal) => {
            checkVisit(current, signal);
            return lean.sopCapture(owner, query, signal);
          },
          signal,
          (i, total) => setProgress(i + ' / ' + total),
        );
        checkVisit(current, signal);
        await playable(files, signal);
        await planImport(draft, source, issued.scope, view.rows, files);
        checkVisit(current, signal);
        setPacket({ rows: view.rows, files });
      }
      setState(view.state as State);
    });
  }

  function wording(index: number, choice: Wording) {
    setPacket((current) =>
      current && current.rows[index] === choice.original
        ? { ...current, edits: { ...current.edits, [index]: choice } }
        : current,
    );
  }

  function finish(include: boolean) {
    if (!pair) return;
    const current = turn.current;
    const { pair_id, scope } = pair;
    const target = { pair_id, scope };
    void task.run(async (signal) => {
      if (include) {
        if (!packet || added || !apply) return;
        // Clear the previous preview while verifying fresh authority. A revoked or changed reply
        // can never put a cached packet back on screen.
        setPacket(undefined);
        setState(undefined);
        const rows = reviewedRows(scope, packet.rows, packet.edits);
        const plan = await planImport(draft, source, scope, rows, packet.files);
        const view: SopCaptureView = await status(target, current, signal);
        // Recheck the original transfer, never the optional local suggestions.
        if (view.state !== 'ready' || JSON.stringify(view.rows) !== JSON.stringify(packet.rows))
          throw new UiFailure('This transfer changed. Check the phone again.');
        checkVisit(current, signal);
        // The draft receives the complete local plan before clearing the inbox. A lost close
        // receipt may be verified independently. It never appends the material a second time.
        apply(plan);
        setAdded(true);
      }
      hide();
      await lean.sopPair(owner, { ...target, action: 'close' }, signal);
    }, close);
  }

  return {
    pair,
    state,
    packet,
    wording,
    remaining,
    unavailable,
    saved,
    added,
    check,
    finish,
    stale,
    progress,
    ...task,
  };
}
