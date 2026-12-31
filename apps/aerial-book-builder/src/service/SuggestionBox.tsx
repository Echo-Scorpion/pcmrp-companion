import { useContext, useEffect, useRef, useState, type Ref } from 'react';
import { MessageSquarePlus, Send } from 'lucide-react';
import { counter, sameContext } from '../lib/remoteProtocol';
import { submitServiceSuggestion } from './client';
import type { UserAccessResponse } from './generated/types.gen';
import {
  suggestionContext,
  suggestionTasks,
  suggestionText,
  type SuggestionDetails,
} from './suggestionContext';
import type { Workflow } from './workspacePages';
import { MySuggestions } from './MySuggestions';
import { SessionWorkContext, useSessionWork } from './sessionWork';
import './suggestions.css';

export function SuggestionBox({
  access,
  trigger,
  screen,
  section,
  desktopVersion,
  onAccessChanged,
  onSent,
}: {
  access: UserAccessResponse | null;
  trigger?: Ref<HTMLButtonElement>;
  screen: Workflow;
  section?: SuggestionDetails['section'];
  desktopVersion?: string;
  onAccessChanged: () => Promise<void>;
  onSent: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const activeRequest = useRef<AbortController | null>(null);
  // Keep the exact command across an uncertain response, including closing and reopening the box.
  const [command, setCommand] = useState<{ id: string; message: string } | null>(null);
  const [message, setMessage] = useState('');
  const [source, setSource] = useState(screen);
  const [includeScreen, setIncludeScreen] = useState(true);
  const [details, setDetails] = useState<SuggestionDetails>({});
  const session = useContext(SessionWorkContext);
  // Keep just one prior section in memory, scoped to this signed-in SuggestionBox.
  const lastPage = useRef<{ current?: Workflow; previous?: Workflow }>({});
  const allowed = access?.permissions.submit_suggestions === true;
  useEffect(() => {
    if (!allowed) lastPage.current = {};
    else if (lastPage.current.current !== screen) {
      lastPage.current = { current: screen, previous: lastPage.current.current };
    }
  }, [allowed, screen]);
  const [comparison, setComparison] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [showMine, setShowMine] = useState(false);
  const confirmed = useSessionWork(
    'suggestion',
    access?.permissions.submit_suggestions !== true
      ? null
      : command
        ? 'pending'
        : message.trim()
          ? 'draft'
          : null,
  );
  useEffect(() => () => activeRequest.current?.abort(), []);
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(false), 5000);
    return () => window.clearTimeout(timer);
  }, [sent]);

  if (access?.permissions.submit_suggestions !== true) return null;
  const context = access.context;
  const preview = suggestionContext(source, desktopVersion, comparison, details);
  const { text, length, valid: canSend } = suggestionText(message, includeScreen ? preview : '');

  async function send() {
    if (!canSend || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const pending = command ?? { id: crypto.randomUUID(), message: text };
    setCommand(pending);
    setSending(true);
    setError('');
    try {
      const reply = await submitServiceSuggestion({
        headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': pending.id },
        body: { expected_context: context, message: pending.message },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (reply.response?.status === 401 || reply.response?.status === 403) {
        setError('Your sign-in does not have permission to send suggestions.');
        await onAccessChanged();
        return;
      }
      if (reply.response?.status === 400 || reply.response?.status === 422) {
        setCommand(null);
        setError('Check your suggestion and try again. Use up to 4,000 characters of plain text.');
        return;
      }
      if (reply.response?.status === 409 && reply.error?.error === 'changed_command') {
        setCommand(null);
        setError(
          'This request was used for different text. Review your suggestion and send it again.',
        );
        return;
      }
      if (
        reply.response?.status !== 200 ||
        reply.data?.contract !== 'companion-v1' ||
        !sameContext(reply.data.context, context) ||
        !counter(reply.data.suggestion_id)
      ) {
        throw new Error();
      }
      setCommand(null);
      setMessage('');
      setIncludeScreen(true);
      setDetails({});
      setComparison(false);
      dialog.current?.close();
      setSent(true);
      confirmed?.('suggestion');
      onSent();
    } catch {
      if (!controller.signal.aborted) {
        setError('Delivery could not be confirmed. Retry sending to confirm this same suggestion.');
      }
    } finally {
      if (!controller.signal.aborted) {
        activeRequest.current = null;
        setSending(false);
      }
    }
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="workspace-nav-button workspace-suggest-button"
        aria-label="Suggest an improvement"
        title="Suggest an improvement"
        aria-haspopup="dialog"
        onClick={() => {
          setSent(false);
          if (!message && !command) {
            const activeArea = screen === 'settings' ? section : screen;
            const markers = session?.snapshot().filter((item) => item.area === activeArea) ?? [];
            const work = markers.some((item) => item.state === 'pending')
              ? 'pending'
              : markers.some((item) => item.state === 'draft')
                ? 'draft'
                : undefined;
            setDetails({ previous: lastPage.current.previous, role: access.role, section, work });
            setSource(screen);
            setComparison(false);
            setIncludeScreen(true);
          }
          dialog.current?.showModal();
        }}
      >
        <MessageSquarePlus size={17} aria-hidden="true" />
        <span>Suggest an improvement</span>
      </button>
      <dialog
        ref={dialog}
        className="suggestion-dialog"
        aria-labelledby="suggestion-heading"
        onClose={() => setShowMine(false)}
        onCancel={(event) => {
          if (sending) event.preventDefault();
        }}
      >
        <h2 id="suggestion-heading">Suggest an improvement</h2>
        {showMine && access.personal_settings ? (
          <MySuggestions
            context={context}
            onBack={() => setShowMine(false)}
            onAccessChanged={onAccessChanged}
          />
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <label htmlFor="suggestion-message">What would you like to improve?</label>
            <textarea
              id="suggestion-message"
              autoFocus
              rows={5}
              value={message}
              aria-describedby="suggestion-help"
              readOnly={sending || !!command}
              onChange={(event) => {
                setMessage(event.target.value);
                setError('');
              }}
            />
            <div id="suggestion-help" className="suggestion-help">
              The administrator sees your signed-in account and when you sent the suggestion.
              <span>{length.toLocaleString()} / 4,000</span>
            </div>
            {preview && (
              <fieldset className="suggestion-context" disabled={sending || !!command}>
                <label>
                  <input
                    type="checkbox"
                    checked={includeScreen}
                    onChange={(event) => setIncludeScreen(event.target.checked)}
                  />{' '}
                  Include screen details
                </label>
                {includeScreen && source === 'quotes' && (
                  <label>
                    <input
                      type="checkbox"
                      checked={comparison}
                      onChange={(event) => setComparison(event.target.checked)}
                    />{' '}
                    This concerns the comparison
                  </label>
                )}
                {includeScreen && (
                  <label className="suggestion-task">
                    What were you doing?
                    <select
                      value={details.task ?? ''}
                      onChange={(event) =>
                        setDetails({
                          ...details,
                          task: (event.target.value || undefined) as SuggestionDetails['task'],
                        })
                      }
                    >
                      <option value="">Optional</option>
                      {Object.entries(suggestionTasks).map(([id, label]) => (
                        <option value={id} key={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <p aria-live="polite">
                  {includeScreen ? 'Included above your message' : 'Optional preview'} · {preview}
                </p>
                <p>
                  {includeScreen
                    ? 'Only this line is added. No screen contents or screenshots are attached.'
                    : 'Only your message will be sent with your account and submission time.'}
                </p>
              </fieldset>
            )}
            {length > 4000 && (
              <p role="alert" className="settings-notice">
                Shorten your suggestion to 4,000 characters.
              </p>
            )}
            {error && (
              <p role="alert" className="settings-notice">
                {error}
              </p>
            )}
            <div className="settings-form-actions">
              {access.personal_settings && (
                <button
                  type="button"
                  className="settings-button"
                  disabled={sending}
                  onClick={() => setShowMine(true)}
                >
                  My suggestions
                </button>
              )}
              <button
                type="button"
                className="settings-button"
                disabled={sending}
                onClick={() => dialog.current?.close()}
              >
                Close
              </button>
              <button className="settings-button workspace-primary" disabled={sending || !canSend}>
                <Send size={15} aria-hidden="true" />
                {sending ? 'Sending…' : command ? 'Retry sending' : 'Send suggestion'}
              </button>
            </div>
          </form>
        )}
      </dialog>
      {sent && (
        <p className="suggestion-confirmation" role="status">
          Suggestion sent.
        </p>
      )}
    </>
  );
}
