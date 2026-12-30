import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import {
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ArrowLeft, FileCheck2, MapPin } from 'lucide-react';
import type { DrawingReadingPosition } from '../DrawingPreview';
import type { SopLink, SopPaper } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import { LeanProblem } from '../LeanShared';
import { useLeanPaper } from '../useLeanPaper';
import { languageName } from '../procedureWork';
import { uploadFiles } from '../sopFiles';
import { issue, render } from './client';
import { CopyList } from './CopyRegister';
import { blank, complete, seen, stampFor, type Stamp } from './model';
import '../drawingLibrary.css';
import './copies.css';

const Preview = lazy(() => import('../DrawingPreview'));
type Job = {
  owner: LeanOwner;
  source: SopLink;
  title: string;
  station: string;
  code: string;
  paper: SopPaper;
  verify: (signal: AbortSignal) => Promise<void>;
  sheet: (stamp: Stamp) => ReactNode;
  back: () => void;
};
type Ready = Stamp & Awaited<ReturnType<typeof render>>;
export function IssueCopy(job: Job) {
  const t = useUiText();
  const { owner, source, title, station, code, sheet, verify, back } = job;
  const { withPaper, portal } = useLeanPaper(owner);
  const task = useLeanTask();
  const [location, change] = useState(station);
  const [preview, show] = useState<Ready>();
  const [issued, finish] = useState<string>();
  async function prepare(signal: AbortSignal) {
    const stamp = stampFor(location);
    if (!stamp.location) throw new Error(t('Name the board, binder or station for this sheet.'));
    const file = await withPaper(sheet(stamp), verify, signal, () => render(owner, signal));
    return { ...stamp, ...file };
  }
  if (issued)
    return (
      <section className="lean-stack" aria-label={t('New paper copy')}>
        <div className="lean-actions">
          <button type="button" onClick={back}>
            <ArrowLeft size={16} /> {t('Print settings')}
          </button>
          <strong role="status">{t('Copy issued. Save the PDF and print one copy.')}</strong>
        </div>
        <CopyList owner={owner} initial={issued} />
      </section>
    );
  if (preview)
    return <Review job={job} ready={preview} back={() => show(undefined)} finish={finish} />;
  return (
    <section className="lean-panel lean-stack sop-copy-form" aria-label={t('Track a paper copy')}>
      <div className="lean-actions">
        <button type="button" onClick={back} disabled={task.busy}>
          <ArrowLeft size={16} /> {t('Print settings')}
        </button>
        <h3>
          {source.procedure_id} {t('· Rev')} {source.revision} · {languageName(code)}
        </h3>
      </div>
      <strong>{title}</strong>
      <p>
        {t('Give this sheet its own number so you can find and replace it when the steps change.')}
      </p>
      <form
        className="lean-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void task.run(prepare, show);
        }}
      >
        <label className="lean-grow">
          {t('Where will you put it?')}
          <input
            maxLength={96}
            required
            value={location}
            disabled={task.busy}
            placeholder={t('For example, Bay 4 board')}
            onChange={(event) => {
              change(event.target.value);
              task.clearError();
            }}
          />
        </label>
        <button className="lean-primary" disabled={task.busy || !location.trim()}>
          <MapPin size={16} />
          {task.busy ? t('Preparing PDF…') : t('Review PDF')}
        </button>
      </form>
      <small>
        {t('Check the PDF, issue it, then confirm placement after you post the sheet.')}
      </small>
      <LeanProblem message={task.error} />
      {portal}
    </section>
  );
}

function Review({
  job,
  ready,
  back,
  finish,
}: {
  job: Job;
  ready: Ready;
  back: () => void;
  finish: (id: string) => void;
}) {
  const t = useUiText();
  const { owner, verify, source, paper, code } = job;
  const { data, file, sha256, copyId, location } = ready;
  const capture = useRef<() => DrawingReadingPosition>(null);
  const task = useLeanTask();
  const [viewed, inspect] = useState(blank);
  const [large, oversized] = useState(false);
  const [message, progress] = useState('');
  const panel = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const rendered = useCallback((page: number, total: number) => {
    if (total > 64) oversized(true);
    inspect((old) => seen(old, page, total));
  }, []);
  async function submit(signal: AbortSignal) {
    if (large || !complete(viewed)) throw new Error(t('Review each PDF page first.'));
    await verify(signal);
    await uploadFiles(owner, [{ sha256 }], { [sha256]: file }, 'instruction', signal, progress, t);
    const receipt = await issue(
      owner,
      {
        procedure_id: source.procedure_id,
        revision: source.revision,
        copy_id: copyId,
        language: code,
        location,
        paper,
        reviewed: true,
        sha256,
        size: file.size,
        pages: viewed.pages,
      },
      signal,
      (saved) => finish(saved.reference),
    );
    return receipt.reference;
  }
  return (
    <dialog
      className="sop-copy-review"
      ref={panel}
      aria-label={t('Review station PDF')}
      onCancel={(event) => {
        event.preventDefault();
        if (!task.busy) back();
      }}
    >
      <div className="lean-actions">
        <button type="button" onClick={back} disabled={task.busy}>
          <ArrowLeft size={16} /> {t('Change location')}
        </button>
        <h3>
          {source.procedure_id} {t('· Rev')} {source.revision} · {location}
        </h3>
      </div>
      <div className="sop-copy-reader">
        <Suspense fallback={<p role="status">{t('Opening PDF…')}</p>}>
          <Preview
            kind="PDF"
            encoded={data}
            filename={copyId + '.pdf'}
            capture={capture}
            onPageRendered={rendered}
          />
        </Suspense>
      </div>
      <div className="lean-actions">
        <button
          type="button"
          className="lean-primary"
          disabled={large || task.busy || !complete(viewed)}
          onClick={() => void task.run(submit, finish)}
        >
          <FileCheck2 size={16} />
          {task.busy ? t('Issuing…') : t('Issue this copy')}
        </button>
        <span role="status">
          {task.busy
            ? message || t('Checking current approval…')
            : large
              ? t('Over 64 pages. Change the layout or reduce the number of pages.')
              : complete(viewed)
                ? t('Check the steps and location. Issuing keeps this PDF on file.')
                : viewed.pages
                  ? formatUi(t('{seen} of {pages} pages viewed. Check each page before issuing.'), {
                      seen: viewed.seen.size,
                      pages: viewed.pages,
                    })
                  : t('Check each page before issuing.')}
        </span>
      </div>
      <LeanProblem message={task.error} />
    </dialog>
  );
}
