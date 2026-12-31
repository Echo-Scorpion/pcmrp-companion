import { DocumentInput } from '../controlledMedia/DocumentInput';
import { useId, useLayoutEffect, useRef } from 'react';
import { Camera, UserRound } from 'lucide-react';
import type { ServiceContext } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { edge } from './personal';
import { paintPhoto } from './personalPhoto';
import { usePersonalProfile } from './usePersonalProfile';

function Preview({ pixels }: { pixels: string | null }) {
  const t = useUiText();
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (canvas.current && pixels) paintPhoto(canvas.current, pixels);
  }, [pixels]);
  const frame = 'h-24 w-24 shrink-0 rounded-xl border border-current/20';
  return pixels ? (
    <canvas
      ref={canvas}
      role="img"
      aria-label={t('Profile photo')}
      width={edge}
      height={edge}
      className={frame}
    />
  ) : (
    <div aria-hidden className={frame + ' grid place-content-center bg-current/5'}>
      <UserRound size={40} />
    </div>
  );
}

export function PersonalProfile({
  context,
  close,
}: {
  context: ServiceContext;
  close: () => void;
}) {
  const t = useUiText();
  const {
    initial,
    name,
    pixels,
    valid,
    locked,
    changed,
    dirty,
    busy,
    error,
    saved,
    retry,
    refresh,
    selectPhoto,
    save,
    rename,
    replace,
  } = usePersonalProfile(context);
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();
  const photo = useId();
  return (
    <section className="space-y-3 text-sm" aria-label={t('Edit my name and photo')}>
      <p>
        {t(
          'Only you see this name and photo. Your sign-in, permissions and past approvals stay the same.',
        )}
      </p>
      {busy === 'reading' && <p role="status">{t('Checking your account…')}</p>}
      {initial && (
        <>
          <fieldset disabled={locked} className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <Preview pixels={pixels} />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="settings-form-actions flex-wrap">
                  <button
                    type="button"
                    className="settings-button"
                    aria-describedby={photo}
                    onClick={() => input.current?.click()}
                  >
                    <Camera size={16} aria-hidden />
                    {pixels ? t('Replace photo') : t('Choose photo')}
                  </button>
                  <DocumentInput
                    hidden
                    ref={input}
                    accept="image/jpeg,image/png"
                    aria-label={t('Profile photo')}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (file) void selectPhoto(file);
                    }}
                  />
                  {pixels && (
                    <button type="button" className="settings-button" onClick={() => replace(null)}>
                      {t('Remove photo')}
                    </button>
                  )}
                  {pixels !== initial.picture && (
                    <button
                      type="button"
                      className="settings-button"
                      onClick={() => replace(initial.picture)}
                    >
                      {t('Undo')}
                    </button>
                  )}
                </div>
                <small id={photo} className="block">
                  {t('Choose a JPEG or PNG up to 10 MB and 25 megapixels.')}
                </small>
                {initial.picture && !pixels && (
                  <p role="status">{t('Saving will remove your photo.')}</p>
                )}
              </div>
            </div>
            <label className="block">
              {t('Display name')}
              <input
                type="text"
                value={name}
                aria-invalid={!valid}
                aria-describedby={hint}
                onChange={(event) => rename(event.target.value)}
                dir="auto"
                className="employee-input block w-full"
                autoComplete="off"
                spellCheck={false}
                maxLength={80}
              />
            </label>
            <small className="block" id={hint}>
              {t('Use up to 80 characters. Leave blank to clear the name.')}
            </small>
            {!valid && (
              <p className="settings-notice" role="alert">
                {t('Enter a name with letters or numbers.')}
              </p>
            )}
          </fieldset>
          {busy === 'saving' && <p role="status">{t('Saving…')}</p>}
          {saved && <p role="status">{t('Profile saved.')}</p>}
        </>
      )}
      {error && (
        <p role="alert" className="settings-notice">
          {t(error)}
        </p>
      )}
      <div className="settings-form-actions flex-wrap">
        {initial && !retry && (
          <button
            type="button"
            disabled={locked || !valid || !changed}
            className="settings-button"
            onClick={() => void save()}
          >
            {t('Save profile')}
          </button>
        )}
        {retry && (
          <button
            type="button"
            disabled={!!busy}
            className="settings-button"
            onClick={() => void save()}
          >
            {t('Retry original request')}
          </button>
        )}
        {error && (
          <button type="button" disabled={!!busy} className="settings-button" onClick={refresh}>
            {t('Refresh profile')}
          </button>
        )}
        <button
          type="button"
          className="settings-button"
          disabled={busy === 'saving'}
          onClick={close}
        >
          {dirty ? t('Discard changes') : t('Close profile')}
        </button>
      </div>
    </section>
  );
}
