import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { getAccountProfile } from '../generated/sdk.gen';
import type { AccountSignIn, ServiceContext, SignInReadiness } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { checkedSignIn } from './signInStatus';
import { RequireMfa } from './RequireMfa';

function AdminTotals({
  counts,
  required,
  staged,
}: {
  counts: SignInReadiness;
  required: boolean;
  staged: boolean;
}) {
  const t = useUiText();
  return (
    <section
      className="space-y-2 border-t border-current/15 pt-3"
      aria-label={t('Administrator check')}
    >
      <h4 className="font-semibold">{t('Administrator check')}</h4>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-sm tabular-nums">
        <dt>{t('Enabled accounts')}</dt>
        <dd>{counts.enabled}</dd>
        <dt>{t('Linked accounts')}</dt>
        <dd>{counts.mapped}</dd>
        <dt>{t('Unassigned')}</dt>
        <dd>{counts.unassigned}</dd>
        <dt>{t('Linked administrators')}</dt>
        <dd>{counts.mapped_administrators}</dd>
        <dt>{t('Links without an active account')}</dt>
        <dd>{counts.inactive}</dd>
      </dl>
      {counts.unassigned > 0 && (
        <p>
          {required
            ? t(
                'Unassigned employees cannot sign in. Ask the service owner to link their accounts.',
              )
            : t('Ask the service owner to link every employee before requiring company sign-in.')}
        </p>
      )}
      {!counts.mapped_administrators && (
        <p>
          {t('Ask the service owner to link an administrator before requiring company sign-in.')}
        </p>
      )}
      {counts.inactive > 0 && (
        <p>{t('Ask the service owner to review links to inactive accounts.')}</p>
      )}
      {!staged && (
        <p className="text-steel">
          {t('These counts check account links only. Test sign-in and recovery separately.')}
        </p>
      )}
    </section>
  );
}

export function SignInSummary({ status }: { status: AccountSignIn }) {
  const t = useUiText();
  const { method, mode, mapped, readiness } = status;
  return (
    <div className="space-y-2 text-sm">
      <dl className="space-y-1">
        <dt className="text-steel">{t('How you signed in')}</dt>
        <dd className="font-semibold">
          {method === 'windows'
            ? t('Windows account')
            : method === 'employee'
              ? t('Companion password')
              : t('Company account')}
        </dd>
        <dt className="text-steel">{t('Company sign-in policy')}</dt>
        <dd className="font-semibold">
          {mode === 'off'
            ? t('Company sign-in is off')
            : mode === 'optional'
              ? t('Optional company sign-in')
              : t('Required with multifactor authentication (MFA)')}
        </dd>
      </dl>
      {mode !== 'off' && (
        <p>{mapped ? t('Linked to company sign-in') : t('Not linked to company sign-in')}</p>
      )}
      {mapped === false && (
        <p>
          {t(
            'Ask the service owner to link your existing account. Changing your email here will not link it.',
          )}
        </p>
      )}
      {method === 'company' ? (
        <p>
          {t('If you lose access to your verification device, contact company sign-in support.')}
        </p>
      ) : method === 'windows' ? (
        <p>{t('For help with your Windows password, contact your IT team.')}</p>
      ) : (
        <p>{t('Forgot your password? Ask a Companion administrator for a temporary password.')}</p>
      )}
      {readiness && (
        <AdminTotals
          counts={readiness}
          required={mode === 'required_mfa'}
          staged={!!status.activation}
        />
      )}
    </div>
  );
}

type State = AccountSignIn | 'checking' | 'failed' | null;
export function SignInCheck({
  context,
  administrator,
  saving,
  setSaving,
}: {
  context: ServiceContext;
  administrator: boolean;
  saving: boolean;
  setSaving: (busy: boolean) => void;
}) {
  const t = useUiText();
  const [result, show] = useState<State>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  function close() {
    active.current?.abort();
    active.current = null;
    show(null);
  }
  async function check() {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    show('checking');
    try {
      const { data, response } = await getAccountProfile({
        headers: { 'X-PCMRP-Contract': 'companion-v1' },
        body: { expected_context: context, include_sign_in: true },
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      if (response?.status !== 200) throw Error();
      show(checkedSignIn(data, context, administrator));
    } catch {
      if (!request.signal.aborted) show('failed');
    } finally {
      if (active.current === request) active.current = null;
    }
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        className="settings-button"
        aria-expanded={!!result}
        disabled={saving}
        onClick={result ? close : () => void check()}
      >
        <ShieldCheck size={16} aria-hidden />
        {result ? t('Close sign-in details') : t('Check sign-in and recovery')}
      </button>
      {result && (
        <section className="space-y-3 text-sm" aria-label={t('Sign-in details')}>
          {result === 'checking' ? (
            <p role="status">{t('Checking your sign-in…')}</p>
          ) : result === 'failed' ? (
            <p role="alert">
              {t(
                'Sign-in details are unavailable. Check your connection and version. If this continues, ask the service owner for help.',
              )}
            </p>
          ) : (
            <>
              <SignInSummary status={result} />
              {administrator && (
                <RequireMfa
                  status={result}
                  context={context}
                  saving={saving}
                  setSaving={setSaving}
                  applied={() =>
                    show({
                      method: 'company',
                      mode: 'required_mfa',
                      mapped: true,
                      readiness: result.readiness,
                    })
                  }
                />
              )}
            </>
          )}
          {result !== 'checking' && (
            <button
              type="button"
              disabled={saving}
              className="settings-button"
              onClick={() => void check()}
            >
              {t('Check again')}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
