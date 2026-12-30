import { DocumentInput } from '../controlledMedia/DocumentInput';
import { useUiText } from '../interfaceLanguage';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Camera, Image, ScanQrCode } from 'lucide-react';
import { feedbackLink } from '../procedureFeedback/code';
import { readCamera } from './camera';
import { stationCode, type ScanTarget } from './codes';
import { readPhoto, ScanProblem } from './reader';
import './stationScan.css';

type Props = { target: ScanTarget; onCode: (value: string) => void };
type ScanState =
  | { step: 'ready'; error?: string }
  | { step: 'camera' | 'photo' }
  | { step: 'review'; code: string };

const labels = {
  procedures: 'a station, feedback, revision, task, folder or procedure request label',
  work: 'a station label or task card',
  tasks: 'a task card',
  kanban: 'a Kanban card or bin label',
  training: 'a training slip',
  matrix: 'a skills matrix',
} as const;

const nextAction = {
  procedures: 'Open procedure',
  work: 'Open procedure',
  tasks: 'Find task',
  kanban: 'Open card',
  training: 'Open slip',
  matrix: 'Open matrix',
} as const;

export function StationScan({ target, onCode }: Props) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="station-scan"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ScanQrCode size={17} aria-hidden />
        {t('Scan code')}
      </button>
      {open && (
        <ScanDialog key={target} target={target} onCode={onCode} close={() => setOpen(false)} />
      )}
    </>
  );
}

function ScanDialog({ target, onCode, close }: Props & { close: () => void }) {
  const t = useUiText();
  const title = useId();
  const hint = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const chooser = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<ScanState>({ step: 'ready' });

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      pending.current?.abort();
      modal.close();
    };
  }, []);

  useLayoutEffect(() => {
    if (state.step === 'ready') chooser.current?.focus();
    else if (state.step === 'review') result.current?.focus();
    else cancel.current?.focus();
  }, [state.step]);

  async function read(file?: File) {
    const request = new AbortController();
    pending.current?.abort();
    pending.current = request;
    setState({ step: file ? 'photo' : 'camera' });
    try {
      const raw = file
        ? await readPhoto(file, request.signal)
        : await readCamera(video.current!, request.signal);
      if (request.signal.aborted) return;
      if (raw === null)
        throw new ScanProblem(
          'No QR code found. Try a closer photo with the whole square in view.',
        );
      const code = stationCode(target, raw);
      if (!code) throw new ScanProblem('This code does not match this field. Scan {target}.');
      setState({ step: 'review', code });
    } catch (error) {
      if (!request.signal.aborted)
        setState({
          step: 'ready',
          error:
            error instanceof ScanProblem
              ? t(error.label).replace('{target}', t(labels[target]))
              : t('Could not read the image. Try another photo or type the code.'),
        });
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  return (
    <dialog
      ref={dialog}
      className="station-scan-dialog"
      aria-labelledby={title}
      aria-describedby={hint}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="lean-heading">
        <h2 id={title}>{t('Scan code')}</h2>
        <button ref={cancel} type="button" onClick={close}>
          {t('Cancel')}
        </button>
      </header>
      <div className="lean-body lean-stack">
        <p id={hint}>
          {state.step === 'review'
            ? t('Check this code against the printed label.')
            : t('Scan the QR code on {target}. Images stay on this device.').replace(
                '{target}',
                t(labels[target]),
              )}
        </p>
        {state.step === 'ready' && (
          <>
            <div className="lean-actions">
              <button
                ref={chooser}
                className="lean-primary"
                type="button"
                onClick={() => input.current?.click()}
              >
                <Image size={17} aria-hidden /> {t('Choose photo')}
              </button>
              <DocumentInput
                ref={input}
                hidden
                aria-label={t('QR photo')}
                accept="image/png,image/jpeg"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void read(file);
                }}
              />
              <button type="button" onClick={() => void read()}>
                <Camera size={17} aria-hidden /> {t('Start camera')}
              </button>
            </div>
            <small>
              {t(
                'Choose a PNG or JPEG up to 10 MB. The camera stops after one code or 30 seconds.',
              )}
            </small>
            {state.error && (
              <p role="alert" className="lean-problem">
                {state.error}
              </p>
            )}
          </>
        )}
        {state.step === 'photo' && <p role="status">{t('Reading photo…')}</p>}
        {state.step === 'camera' && (
          <p role="status">{t('Keep one QR code in view with all four corners visible.')}</p>
        )}
        <video
          ref={video}
          hidden={state.step !== 'camera'}
          muted
          playsInline
          disablePictureInPicture
          aria-label={t('Camera preview')}
        />
        {state.step === 'review' && (
          <>
            <h3 ref={result} tabIndex={-1}>
              {state.code}
            </h3>
            <p>
              {t('Choose')} <b>{t('Use code')}</b> {t('to fill the field. Then choose')}{' '}
              <b>
                {target === 'procedures' && feedbackLink(state.code)
                  ? t('Open feedback')
                  : t(nextAction[target])}
              </b>{' '}
              {t('when ready.')}
            </p>
            <div className="lean-actions">
              <button
                type="button"
                className="lean-primary"
                onClick={() => {
                  onCode(state.code);
                  close();
                }}
              >
                {t('Use code')}
              </button>
              <button type="button" onClick={() => setState({ step: 'ready' })}>
                {t('Scan again')}
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
