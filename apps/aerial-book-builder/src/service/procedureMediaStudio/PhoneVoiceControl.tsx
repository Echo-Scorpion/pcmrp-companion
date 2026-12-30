import { useUiText } from '../interfaceLanguage';
import type { usePhoneVoice } from './usePhoneVoice';

export function PhoneVoiceControl({ phone }: { phone: ReturnType<typeof usePhoneVoice> }) {
  const t = useUiText();
  if (!phone.supported) return null;
  return (
    <div className="lean-stack tight">
      {phone.voice ? (
        <>
          <p role="status">
            {t(
              'English dictation is ready on this device. Check numbers and part names before adding the text.',
            )}
          </p>
          <div className="lean-actions">
            <button type="button" onClick={phone.release}>
              {t('Release voice model')}
            </button>
          </div>
        </>
      ) : (
        <>
          {phone.failed && (
            <p role="alert">
              {t(
                'Could not load English dictation. Type the instruction or ask your service owner for help.',
              )}
            </p>
          )}
          <p>
            {t(
              'Load the English voice model from your company server. Audio stays on this device.',
            )}{' '}
            (67 MB)
          </p>
          <div className="lean-actions">
            <button type="button" disabled={phone.loading} onClick={() => void phone.prepare()}>
              {phone.loading ? t('Preparing English dictation…') : t('Load English dictation')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
