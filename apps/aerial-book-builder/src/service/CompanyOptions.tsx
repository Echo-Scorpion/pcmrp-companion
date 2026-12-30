import { useUiText } from './interfaceLanguage';
import type { Policy } from './useCompanyPolicy';

export function CompanyOptions({
  policy,
  busy,
  waiting,
  start,
  check,
}: {
  policy: Policy | 'failed' | null;
  busy: boolean;
  waiting: boolean;
  start: () => void;
  check: () => void;
}) {
  const t = useUiText();
  if (!policy) return <p role="status">{t('Checking sign-in options…')}</p>;
  if (policy === 'failed')
    return (
      <div role="alert">
        <p>
          {t(
            'Companion could not check how to sign in. Check your connection, then try again. If this continues, contact the service owner.',
          )}
        </p>
        <button className="settings-button" type="button" onClick={check}>
          {t('Check again')}
        </button>
      </div>
    );
  if (policy.mode === 'off')
    return <p className="text-sm text-steel">{t('Company sign-in is off')}</p>;
  return (
    <div className="space-y-2">
      <p>
        {policy.mode === 'required_mfa'
          ? t(
              'Use your company account. Complete the second verification step in your browser, then return here.',
            )
          : t('Use your company account in your browser or enter a Companion password below.')}
      </p>
      {waiting ? (
        <p role="status">
          {t('Complete sign-in in your browser within three minutes, then return here.')}
        </p>
      ) : (
        <button
          type="button"
          className="settings-button workspace-primary"
          onClick={start}
          disabled={busy}
        >
          {t('Sign in with {provider}').replace('{provider}', policy.provider ?? '')}
        </button>
      )}
      {policy.mode === 'required_mfa' && (
        <p className="text-sm text-steel">
          {t('If you lose access to your verification device, contact company sign-in support.')}
        </p>
      )}
    </div>
  );
}
