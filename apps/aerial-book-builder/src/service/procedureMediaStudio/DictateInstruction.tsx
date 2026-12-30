import { UiFailure, issueText } from '../interfaceLanguage/issue';
import { wordingLabel } from '../procedureWriting/writing';
import { useUiText } from '../interfaceLanguage';
import { Mic, Square } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ModelAction } from '../procedureAi/ModelAction';
import { useModel } from '../procedureAi/useModel';
import { polishBlock, polishWords } from '../procedureAi/wording';
import {
  appendDictation,
  dictate,
  dictationOptions,
  hasLocalSpeech,
  speechLanguage,
} from './dictation';
import { dictateWithPack, usePackVoice } from './packDictation';
import { usePhoneVoice } from './usePhoneVoice';
import { PhoneVoiceControl } from './PhoneVoiceControl';
import './studio.css';

type Props = {
  language: string;
  value: string;
  change: (next: string) => void;
  step?: string;
  handheld?: boolean;
};

export function DictateInstruction(props: Props) {
  const t = useUiText();
  const [open, show] = useState(false);
  return (
    <div className="lean-actions">
      <button type="button" aria-haspopup="dialog" onClick={() => show(true)}>
        <Mic size={15} aria-hidden />
        {t('Dictate instruction')}
        {props.step && ' · ' + props.step}
      </button>
      {open && createPortal(<Review {...props} close={() => show(false)} />, document.body)}
    </div>
  );
}

function Review({ language, value, change, close, step, handheld }: Props & { close: () => void }) {
  const t = useUiText();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const review = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<AbortController | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const [words, edit] = useState('');
  const [selection, choose] = useState('');
  const [source] = useState({ value, language, step });
  const stale = value !== source.value || language !== source.language || step !== source.step;
  const [error, warn] = useState<UiFailure>();
  const [status, setStatus] = useState<'starting' | 'listening' | 'stopping'>();
  const locale = speechLanguage(language, navigator.languages ?? []);
  const desktopVoice = usePackVoice(language);
  const phone = usePhoneVoice(!!handheld && !stale && !desktopVoice, language);
  const voice = desktopVoice ?? phone.voice;
  const polish = useModel(
    { kind: 'polish', language },
    words,
    stale ? 'The step changed. Reopen dictation.' : polishBlock(language, words),
    (model, signal) => polishWords(model, signal, language, words),
  );
  const options = [...dictationOptions(words, language), ...(polish.result ?? [])];
  const choice = options.findIndex((option) => option.text === selection) + 1;

  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    const cancel = () => {
      if (!pending.current) return;
      pending.current.abort();
      pending.current = null;
      stop.current = null;
      setStatus(undefined);
      warn(new UiFailure('Dictation stopped when the window was hidden. Try again.'));
    };
    const hidden = () => {
      if (document.hidden) cancel();
    };
    window.addEventListener('pagehide', cancel);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', cancel);
      document.removeEventListener('visibilitychange', hidden);
      pending.current?.abort();
      panel.close();
    };
  }, []);

  const voiceId = voice?.id;
  useLayoutEffect(() => {
    if (stale && pending.current) {
      pending.current.abort();
    }
    return () => {
      if (voiceId) pending.current?.abort();
    };
  }, [stale, voiceId]);

  async function listen() {
    if (pending.current || words.trim() || stale || document.hidden || phone.loading) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus('starting');
    warn(undefined);
    try {
      const ready = (finish: () => void) => {
        stop.current = finish;
        setStatus('listening');
      };
      const transcript = voice
        ? await dictateWithPack({
            language,
            signal: controller.signal,
            ready,
            valid: voice.valid,
            narrate: voice.narrate,
            stopping: () => setStatus('stopping'),
          })
        : await dictate(locale, controller.signal, ready);
      if (!controller.signal.aborted) edit(transcript);
    } catch (cause) {
      if (!controller.signal.aborted)
        warn(
          cause instanceof UiFailure
            ? cause
            : new UiFailure('Dictation stopped. Check microphone access and try again.'),
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        stop.current = null;
        setStatus(undefined);
      }
    }
  }
  function apply() {
    if (stale) return;
    try {
      change(appendDictation(value, options[choice - 1]?.text ?? words));
      close();
    } catch (cause) {
      warn(
        cause instanceof UiFailure
          ? cause
          : new UiFailure('Dictation stopped. Check microphone access and try again.'),
      );
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      className="lean-area media-studio studio-dictation"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="lean-heading">
        <h2 id={title}>
          {t('Dictate instruction')}
          {step && ' · ' + step}
        </h2>
        <button type="button" onClick={close}>
          {t('Cancel')}
        </button>
      </header>
      <div className="studio-body lean-stack">
        {phone.supported && !status && (!words.trim() || phone.voice) && (
          <PhoneVoiceControl phone={phone} />
        )}
        {voice || (hasLocalSpeech() && locale) ? (
          <>
            <p>
              {t('On-device speech ·')} {locale}
              {t('. Speak after the microphone starts. It stops after 59 seconds.')}
            </p>
            <div className="lean-actions">
              {status ? (
                <>
                  <p role="status">
                    {status === 'starting'
                      ? t('Checking local speech and microphone access…')
                      : status === 'listening'
                        ? t('Listening…')
                        : t('Finishing dictation…')}
                  </p>
                  {status === 'listening' && (
                    <button
                      type="button"
                      className="lean-primary"
                      onClick={() => {
                        setStatus('stopping');
                        stop.current?.();
                      }}
                    >
                      <Square size={14} aria-hidden /> {t('Stop dictation')}
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  disabled={stale || !!words.trim() || phone.loading}
                  onClick={() => void listen()}
                >
                  <Mic size={16} aria-hidden /> {t('Start microphone')}
                </button>
              )}
            </div>
          </>
        ) : phone.supported ? null : (
          <p>
            {t(
              'This device has no built-in dictation available here. Use an approved on-device input method below.',
            )}
          </p>
        )}
        {!status && (
          <>
            <small>
              {handheld
                ? t(
                    'Say the action and amount. Check what you said in the box below. You can also type here.',
                  )
                : t(
                    'On Windows 11, turn on Voice access under Settings → Accessibility → Speech. With its language installed, select the box below and dictate using Voice access. You can also type corrections here.',
                  )}
            </small>
            <label>
              {t('Words to add')}
              <textarea
                ref={review}
                lang={locale}
                dir="auto"
                rows={4}
                value={words}
                onChange={(event) => {
                  edit(event.target.value);
                  choose('');
                  warn(undefined);
                }}
              />
            </label>
            {words.trim() && !polish.result && (
              <ModelAction
                action={polish.action}
                label={t('Polish dictated words with on-device AI')}
                detail={t('Review three alternatives before adding your words.')}
              />
            )}
            {options.length > 0 && (
              <fieldset className="lean-stack tight">
                <legend>{t('Choose wording')}</legend>
                {[{ label: 'Keep my words', text: words }, ...options].map(({ label, text }, i) => (
                  <label className="lean-check" key={label}>
                    <input
                      type="radio"
                      name={title}
                      checked={choice === i}
                      onChange={() => {
                        choose(i ? text : '');
                        warn(undefined);
                      }}
                    />
                    <span>
                      <b>{wordingLabel(label, t)}</b>
                      {i > 0 && <span className="studio-phrasing">{text}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            <small>
              {t(
                'Check part codes, quantities and units. Your words will go at the end of this instruction.',
              )}
            </small>
            <div className="lean-actions">
              {!handheld && (
                <button type="button" onClick={() => review.current?.focus()}>
                  {t('Focus for voice access')}
                </button>
              )}
              {words && (
                <button
                  type="button"
                  onClick={() => {
                    edit('');
                    choose('');
                    warn(undefined);
                  }}
                >
                  {t('Clear words')}
                </button>
              )}
              <button
                type="button"
                disabled={stale || !words.trim()}
                className="lean-primary"
                onClick={apply}
              >
                {t('Add to instruction')}
              </button>
            </div>
          </>
        )}
        {error && (
          <p className="lean-problem" role="alert">
            {issueText(error, t)}
          </p>
        )}
      </div>
    </dialog>
  );
}
