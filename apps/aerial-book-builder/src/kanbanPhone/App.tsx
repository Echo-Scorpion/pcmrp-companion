import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, PackageCheck } from 'lucide-react';
import { Handheld, LanguageSwitch } from '../handheld/Handheld';
import { readPhoto } from '../service/stationScan/reader';
import { uppercaseCardKey } from '../service/kanbanCards';
import { cardQuery } from './draft';
import { useWords } from './labels';
import { PickImage, Text } from './Fields';
import { openCard, PhoneIssue, type PhoneView, type Notice, type Query } from './requests';
import { Editor } from './Editor';
import './phone.css';

type Result = { id: string; revision: string; review: boolean };
type Stage =
  | { name: 'start' }
  | { name: 'editing'; view: PhoneView }
  | { name: 'done'; result: Result }
  | { name: 'closed'; reason?: Notice };

function Start({ open }: { open: (view: PhoneView) => void }) {
  const { t, issue } = useWords();
  const [intent, choose] = useState<Query['intent']>('new');
  const [text, enter] = useState('');
  const [problem, alert] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const entry = useRef<HTMLInputElement>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!busy && problem === 'number') {
      entry.current?.focus();
      entry.current?.select();
    }
  }, [busy, problem]);
  async function lookup(file?: File) {
    if (active.current || (!file && document.hidden)) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    alert(undefined);
    try {
      if (file) {
        const raw = await readPhoto(file, controller.signal);
        controller.signal.throwIfAborted();
        if (!raw || !cardQuery(raw, 'edit').label_version) throw new PhoneIssue('number');
        choose('edit');
        enter(uppercaseCardKey(raw.trim()));
        return;
      }
      const view = await openCard(cardQuery(text, intent), controller.signal);
      controller.signal.throwIfAborted();
      if (!document.hidden) open(view);
    } catch (error) {
      if (!controller.signal.aborted)
        alert(error instanceof PhoneIssue ? error.code : file ? 'photo' : 'retry');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }
  return (
    <>
      <h1>{t('Kanban cards')}</h1>
      <p>
        {t(
          'Enter a new card ID or scan an existing bin label. A Windows account with Kanban supervision is required.',
        )}
      </p>
      <form
        className="kp-group"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) void lookup();
        }}
      >
        <fieldset disabled={busy}>
          <div className="kp-pair">
            {(['new', 'edit'] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={intent === value}
                onClick={() => {
                  choose(value);
                  alert(undefined);
                }}
              >
                {value === 'new' ? t('New card') : t('Edit card')}
              </button>
            ))}
          </div>
          <Text
            name="Card ID"
            entry={entry}
            invalid={problem === 'number'}
            example={intent === 'new' ? 'BIN-24' : 'KB/BIN-24/2'}
            max={67}
            value={text}
            change={(value) => {
              enter(uppercaseCardKey(value));
              alert(undefined);
            }}
          />
          <small>
            {intent === 'new'
              ? t(
                  'Use up to 31 letters, numbers, periods, underscores or hyphens. Start with a letter or number.',
                )
              : t('Scan the printed QR with the camera or type the ID.')}
          </small>
          {intent === 'edit' && <PickImage scan read={(file) => void lookup(file)} />}
          <button type="submit" className="primary" disabled={!text.trim()}>
            {intent === 'new' ? t('Check ID') : t('Open card')}
          </button>
        </fieldset>
      </form>
      {busy && <p role="status">{t('Checking card…')}</p>}
      {problem && <p role="alert">{issue(problem)}</p>}
      <small>
        {t('Use a staff phone in a private area. Work stays in this tab until you save or leave.')}
      </small>
    </>
  );
}

function Page() {
  const [stage, go] = useState<Stage>({ name: 'start' });
  const { t, issue } = useWords();
  useEffect(() => {
    const leave = () => go({ name: 'closed' });
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, []);
  return (
    <div className="kp">
      <header>
        <strong>
          <PackageCheck aria-hidden /> UTEM <span>· Kanban</span>
        </strong>
        <LanguageSwitch />
      </header>
      <main>
        {stage.name === 'start' && <Start open={(view) => go({ name: 'editing', view })} />}
        {stage.name === 'editing' && (
          <Editor
            view={stage.view}
            close={(reason) => go({ name: 'closed', reason })}
            restart={() => go({ name: 'start' })}
            saved={(result) => go({ name: 'done', result })}
          />
        )}
        {stage.name === 'done' && (
          <>
            <h1>
              <CheckCircle2 aria-hidden /> {stage.result.id}
            </h1>
            <section>
              <h2>
                {stage.result.review ? t('Review submission') : t('Saved version')} ·{' '}
                {stage.result.revision}
              </h2>
              <p>
                {stage.result.review
                  ? t('A different supervisor must approve this card before printing.')
                  : t(
                      'This saves a released version. Print and replace the labels at the workstation.',
                    )}
              </p>
              <small>{t('Finish at a workstation. No order or email was sent.')}</small>
            </section>
            <button type="button" className="primary" onClick={() => go({ name: 'start' })}>
              {t('Open another card')}
            </button>
            <button type="button" onClick={() => go({ name: 'closed' })}>
              {t('Close')}
            </button>
          </>
        )}
        {stage.name === 'closed' && (
          <>
            <h1>{t('Card closed')}</h1>
            {stage.reason && <p role="alert">{issue(stage.reason)}</p>}
            <p>{t('Open the staff code again to continue.')}</p>
            <small>{t('Check card history before starting again if you were saving.')}</small>
          </>
        )}
      </main>
    </div>
  );
}

export function KanbanApp() {
  return (
    <Handheld>
      <Page />
    </Handheld>
  );
}
