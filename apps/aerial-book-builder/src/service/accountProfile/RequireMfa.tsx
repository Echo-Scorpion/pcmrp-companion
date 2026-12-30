import { useEffect, useRef, useState } from 'react';
import { requireCompanyMfa } from '../generated/sdk.gen';
import type { AccountSignIn, ServiceContext } from '../generated/types.gen';
import { useUiText, type UiKey } from '../interfaceLanguage';
import { useReceiptCounts } from '../sessionWork';
import { activationReady, checkedMfaResult } from './mfaActivation';

type Props = {
  status: AccountSignIn;
  context: ServiceContext;
  saving: boolean;
  setSaving: (busy: boolean) => void;
  applied: () => void;
};

const signInAgain =
  'Sign out and sign back in with your company account. Confirm this change within 5 minutes.';
const changed = 'Sign-in requirements changed. Check again before continuing.';

export function RequireMfa({ status, context, saving, setSaving, applied }: Props) {
  const t = useUiText();
  const [confirmed, confirm] = useState(false);
  const [retry, setRetry] = useState<string>();
  const [problem, warn] = useState<UiKey>();
  const request = useRef<AbortController | null>(null);
  const receipts = useReceiptCounts('navigation');
  useEffect(() => () => request.current?.abort(), []);
  const { activation, readiness } = status;
  if (status.mode !== 'optional' || !readiness) return null;
  if (!activation)
    return (
      <p>{t('Ask the service owner to prepare MFA and verify recovery before you turn it on.')}</p>
    );
  const ready = activationReady(status);
  const blocked = !ready || saving || !!problem;
  const revision = activation.revision;

  async function submit() {
    if (request.current || blocked || !confirmed) return;
    const command = retry ?? crypto.randomUUID();
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    receipts.sent(command);
    try {
      const reply = await requireCompanyMfa({
        headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': command },
        body: { expected_context: context, expected_revision: revision, recovery_confirmed: true },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const http = reply.response?.status;
      if (http === 401 || http === 403) {
        receipts.responded(command, http);
        setRetry(undefined);
        warn('Access changed. Sign in again to check your role.');
        return;
      }
      const result = checkedMfaResult(http, reply.data ?? reply.error, context, revision);
      setRetry(undefined);
      if (result === 'required_mfa') {
        receipts.verified(command);
        applied();
        return;
      }
      receipts.responded(command, http);
      warn(
        result === 'sign_in_again'
          ? signInAgain
          : result === 'check_sign_ins'
            ? 'Accounts or MFA checks changed. Check again.'
            : changed,
      );
    } catch {
      // Never send a second, independent approval on a lost or malformed reply.
      if (!controller.signal.aborted) setRetry(command);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <section
      aria-label={t('Company MFA setup')}
      className="space-y-3 border-t border-current/15 pt-3"
    >
      <h4 className="font-semibold">{t('Company MFA setup')}</h4>
      <div className="flex flex-wrap justify-between gap-2">
        <span>{t('Passed MFA in the last 7 days')}</span>
        <strong className="tabular-nums">
          {activation.tested} / {readiness.enabled}
        </strong>
      </div>
      {!ready ? (
        <p>
          {!activation.fresh && status.mapped
            ? t(signInAgain)
            : t(
                'Each enabled employee must sign in with their company account and complete the second check.',
              )}
        </p>
      ) : (
        <>
          <p>
            {t(
              'All other sessions will end. Everyone will need a company account and a second sign-in step.',
            )}
          </p>
          <p>{t('Only the service owner can restore the previous setup during maintenance.')}</p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={confirmed}
              disabled={blocked || !!retry}
              onChange={(event) => confirm(event.currentTarget.checked)}
            />
            <span>{t('I confirmed the recovery plan with the service owner.')}</span>
          </label>
          {retry && !saving && (
            <p role="alert">
              {t('The result is unknown. Check again or retry this same request.')}
            </p>
          )}
          {problem && <p role="alert">{t(problem)}</p>}
          <button
            className="settings-button workspace-primary"
            type="button"
            disabled={!confirmed || blocked}
            onClick={() => void submit()}
          >
            {saving
              ? t('Requiring MFA…')
              : retry
                ? t('Retry MFA request')
                : t('Require MFA for everyone')}
          </button>
        </>
      )}
    </section>
  );
}
