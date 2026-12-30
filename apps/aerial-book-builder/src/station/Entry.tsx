import { useHandheld } from '../handheld/language';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Camera, KeyRound, Monitor, ScanLine } from 'lucide-react';
import { readPhoto, ScanProblem } from '../service/stationScan/reader';
import { ticket } from './keys';
import { readCamera } from '../service/stationScan/camera';

type Props = {
  station: boolean;
  onCode: (code: string) => void;
  busy: boolean;
  error?: string;
  preload?: string;
  reset: () => void;
};
export function Entry({ station, onCode, busy, error, preload, reset }: Props) {
  const { t, notice: localNotice } = useHandheld();
  const [value, update] = useState(preload ?? '');
  const [working, setWorking] = useState(false);
  const [camera, live] = useState(false);
  const preview = useRef<HTMLVideoElement>(null);
  const [problem, warn] = useState('');
  const pending = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const kind = station ? 'DESK' : 'LEARN';
  useEffect(() => {
    input.current?.focus();
    return () => pending.current?.abort();
  }, []);
  function check(raw: string) {
    const code = ticket(raw, kind);
    if (!code) {
      warn(
        station
          ? 'Ask a supervisor for the station code. A personal training slip will not set up this device.'
          : 'Use the private code printed on your training slip. Ask your trainer for a new one if needed.',
      );
      update('');
      return;
    }
    warn('');
    update('');
    onCode(code);
  }
  async function scan(file?: File) {
    pending.current?.abort();
    const ctrl = new AbortController();
    pending.current = ctrl;
    setWorking(true);
    live(!file);
    warn('');
    try {
      const found = file
        ? await readPhoto(file, ctrl.signal)
        : await readCamera(preview.current!, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (found) check(found);
      else warn('No code found. Try a clearer photo of the entire square or type the code.');
    } catch (reason) {
      if (!ctrl.signal.aborted)
        warn(
          reason instanceof ScanProblem
            ? reason.message
            : 'Unable to read this image. Type the code instead.',
        );
    } finally {
      if (!ctrl.signal.aborted) {
        setWorking(false);
        live(false);
      }
    }
  }
  return (
    <article className="card entry">
      <div className="eyebrow">
        {station ? <Monitor /> : <ScanLine />}
        {station ? t('Supervisor setup') : t('Training station')}
      </div>
      <h1>{station ? t('Set up this device') : t('Start your lesson')}</h1>
      <p>
        {station
          ? t(
              'In Companion, go to Skills → Assignments → Shared training station. Scan the station code or enter it here.',
            )
          : t('Scan your private training slip or enter the code under the square.')}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !working) check(value);
        }}
        autoComplete="off"
      >
        <video ref={preview} playsInline muted hidden={!camera} aria-label={t('Live scanner')} />
        {camera ? (
          <button
            type="button"
            onClick={() => {
              pending.current?.abort();
              setWorking(false);
              live(false);
            }}
          >
            {t('Stop camera')}
          </button>
        ) : (
          <button
            className="primary wide"
            type="button"
            disabled={busy || working}
            onClick={() => void scan()}
          >
            <Camera />
            {t('Scan with camera')}
          </button>
        )}
        <label className="scan">
          {' '}
          {working && !camera ? t('Reading photo…') : t('Choose a photo of the code')}
          <input
            type="file"
            accept="image/png,image/jpeg"
            disabled={busy || working}
            onChange={(e) => {
              const file = e.target.files?.item(0);
              e.target.value = '';
              if (file) void scan(file);
            }}
          />
        </label>
        <div className="choice">
          <span>{t('or')}</span>
        </div>
        <label>
          {station ? t('Station code') : t('Your training code')}
          <input
            ref={input}
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            aria-invalid={!!problem}
            aria-describedby="code-help"
            disabled={busy || working}
            value={value}
            onChange={(e) => {
              update(e.target.value);
              warn('');
            }}
            maxLength={64}
          />
        </label>
        <div className="helper" id="code-help">
          <KeyRound size={15} /> {t('You can leave out the dashes.')}
        </div>
        {(problem || error) && (
          <p className="alert" role="alert">
            {localNotice(problem || error || '')}
          </p>
        )}
        <button className="wide" type="submit" disabled={busy || working || !value.trim()}>
          {busy ? t('Checking…') : station ? t('Use this station') : t('Open my lesson')}
          <ArrowRight />
        </button>
      </form>
      {!station && (
        <button type="button" className="link" onClick={reset}>
          {t('End station setup')}
        </button>
      )}
    </article>
  );
}
