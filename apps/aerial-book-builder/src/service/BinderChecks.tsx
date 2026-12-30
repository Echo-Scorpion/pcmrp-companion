import { useContext, useEffect, useRef, useState } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { readBinderHistory, recordBinderCheck } from './client';
import { UserAccessContext } from './userAccess';
import type { BinderFinding, BinderHistory, BinderTarget } from './generated/types.gen';
import {
  checkedHistory,
  findingProblem,
  findings,
  reprintReasons,
  type PacketPages,
} from './binderReview';
import { BinderEntries } from './BinderEntries';
import './binderChecks.css';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const empty: BinderFinding = {
  packet: 1,
  checker: '',
  finding: 'unknown',
  missing_pages: '',
  reprint_reason: null,
};
type Props = {
  target: BinderTarget;
  pages: PacketPages[];
  online: boolean;
  replaces?: string | null;
};

export function BinderChecks({ target, pages, online, replaces }: Props) {
  const access = useContext(UserAccessContext);
  const [expanded, setExpanded] = useState(false);
  if (!sameContext(access?.context, target.expected_context) || !pages.length) return null;
  return (
    <details className="binder-checks" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Physical binder checks · {target.group_id.slice(-8)}</summary>
      {expanded && (
        <>
          <p>
            Record what you found. These notes never change Windows evidence, confirm delivery or
            start a print.
          </p>
          {replaces && (
            <p>
              Linked to {replaces.slice(-8)}. Check that submission for the original reprint
              request.
            </p>
          )}
          {online ? (
            <CheckPanel key={JSON.stringify(target)} pages={pages} target={target} />
          ) : (
            <p role="status">Reconnect to review and record binder checks.</p>
          )}
        </>
      )}
    </details>
  );
}

function CheckPanel({ target, pages }: Pick<Props, 'target' | 'pages'>) {
  const [history, setHistory] = useState<BinderHistory>();
  const [older, setOlder] = useState(false);
  const [note, setNote] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [],
  );
  const problem = findingProblem(note, pages);
  async function perform(before: number | null = null, save = false) {
    if (current.current || (save && (!history || older || problem))) return;
    const task = new AbortController();
    current.current = task;
    setBusy(true);
    setMessage('');
    const interrupted = save
      ? 'Could not confirm this check. Read the latest entries before recording anything else.'
      : 'Could not read verified checks. Use Refresh checks when connected to a compatible service.';
    const timeout = setTimeout(() => {
      if (current.current !== task) return;
      task.abort();
      current.current = null;
      setHistory(undefined);
      setBusy(false);
      setMessage(interrupted);
    }, 15000);
    try {
      const attempt =
        save && history
          ? { command: crypto.randomUUID(), expected: history.revision, check: note }
          : undefined;
      const reply = attempt
        ? await recordBinderCheck({
            headers: { ...headers, 'X-PCMRP-Command-Id': attempt.command },
            body: { target, expected_revision: attempt.expected, check: attempt.check },
            signal: task.signal,
          })
        : await readBinderHistory({ headers, body: { target, before }, signal: task.signal });
      if (task.signal.aborted) return;
      if (!reply.response?.ok) throw new Error('Unavailable');
      const verified = checkedHistory(reply.data, target, pages, before, attempt);
      setHistory(verified);
      setOlder(before !== null);
      if (attempt) {
        setMessage('Binder check recorded. Nothing was sent to the printer.');
        setNote({ ...empty, packet: note.packet });
      }
    } catch {
      if (!task.signal.aborted) {
        setHistory(undefined);
        setMessage(interrupted);
      }
    } finally {
      clearTimeout(timeout);
      if (current.current === task) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <>
      <div className="binder-steps">
        <button
          type="button"
          className="settings-button"
          disabled={busy}
          onClick={() => void perform()}
        >
          Refresh checks
        </button>
        {history?.before && (
          <button
            type="button"
            className="settings-button"
            disabled={busy}
            onClick={() => void perform(history.before)}
          >
            Older checks
          </button>
        )}
      </div>
      {(busy || message) && <p role="status">{busy ? 'Checking the saved record…' : message}</p>}
      {!history && !message && !busy && (
        <p>Refresh checks to read this signed-in account’s records before adding one.</p>
      )}
      {history && (
        <>
          <BinderEntries history={history} pages={pages} />
          {older ? (
            <p>Refresh checks to return to the latest entries.</p>
          ) : history.revision >= 1024 ? (
            <p role="status">
              This group’s check history is full. Keep the existing record and contact support.
            </p>
          ) : (
            <fieldset disabled={busy}>
              <legend>Add a physical check</legend>
              <label>
                Packet
                <select
                  value={note.packet}
                  onChange={(e) =>
                    setNote({ ...empty, checker: note.checker, packet: Number(e.target.value) })
                  }
                >
                  {pages.map(({ name, pages }, index) => (
                    <option key={index} value={index + 1}>
                      {index + 1}. {name} · {pages} pages
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Checked by (initials)
                <input
                  maxLength={6}
                  value={note.checker}
                  autoComplete="off"
                  onChange={(e) => setNote({ ...note, checker: e.target.value.toUpperCase() })}
                />
              </label>
              <label>
                What was in the binder?
                <select
                  value={note.finding}
                  onChange={(e) =>
                    setNote({
                      ...note,
                      finding: e.target.value as BinderFinding['finding'],
                      missing_pages: '',
                    })
                  }
                >
                  {Object.entries(findings).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {note.finding === 'partial' && (
                <label>
                  Missing pages
                  <input
                    value={note.missing_pages}
                    maxLength={160}
                    placeholder="2-3,5"
                    autoComplete="off"
                    onChange={(e) => setNote({ ...note, missing_pages: e.target.value })}
                  />
                </label>
              )}
              <label>
                Reason to request a reprint
                <select
                  value={note.reprint_reason ?? ''}
                  onChange={(e) =>
                    setNote({
                      ...note,
                      reprint_reason: (e.target.value || null) as BinderFinding['reprint_reason'],
                    })
                  }
                >
                  <option value="">No reprint requested</option>
                  {Object.entries(reprintReasons).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {problem ||
                  'Save this check for the current submission. Corrections are new entries.'}
              </p>
              <button
                type="button"
                className="settings-button"
                disabled={!!problem}
                onClick={() => void perform(null, true)}
              >
                Record binder check
              </button>
            </fieldset>
          )}
        </>
      )}
    </>
  );
}
