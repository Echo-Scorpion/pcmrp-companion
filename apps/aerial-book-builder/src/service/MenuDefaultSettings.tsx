import { useUiText, type UiKey } from './interfaceLanguage';
import { useEffect, useRef, useState } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { savePersonalMenu } from './client';
import { useSessionWork } from './sessionWork';
import type { PersonalSettings, SavePersonalMenuBody, ServiceContext } from './generated/types.gen';
import { menuLabels, type MenuLayout } from './menuDefault';
import { confirmMenuSave } from './navigationPreference';
import { usePreferenceFocus } from './usePreferenceFocus';

export function MenuDefaultSettings({
  context,
  personal,
  layout,
  choose,
  refreshAccess,
}: {
  context: ServiceContext;
  personal: PersonalSettings;
  layout: MenuLayout;
  choose: (layout: MenuLayout) => void;
  refreshAccess: () => Promise<void>;
}) {
  const t = useUiText();
  const [saving, setSaving] = useState(false);
  const { group, remember } = usePreferenceFocus(
    context.instance_id + '/' + context.actor_sid,
    saving,
  );
  const [notice, setNotice] = useState<UiKey>();
  const [pending, setPending] = useState<{ id: string; body: SavePersonalMenuBody } | null>(null);
  const active = useRef<AbortController | null>(null);
  const confirmed = useSessionWork('navigation', pending ? 'pending' : null);
  useEffect(() => () => active.current?.abort(), []);
  const saved = personal.default_menu;

  async function save(next: MenuLayout | null) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const command = pending ?? {
      id: crypto.randomUUID(),
      body: { expected_context: context, expected_revision: personal.menu_revision, layout: next },
    };
    setSaving(true);
    setPending(command);
    setNotice(undefined);
    try {
      const { data, response } = await savePersonalMenu({
        headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': command.id },
        body: command.body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (
        response?.status === 409 ||
        response?.status === 403 ||
        response?.status === 401 ||
        (data && !sameContext(data.context, context))
      ) {
        setNotice('Check your current sign-in and saved default before trying again.');
        setPending(null);
        await refreshAccess();
        return;
      }
      if (response?.status !== 200 || !confirmMenuSave(command.body, data)) throw new Error();
      setPending(null);
      setNotice(command.body.layout ? 'Default saved.' : 'Default cleared.');
      confirmed?.('navigation');
      await refreshAccess();
    } catch {
      if (!controller.signal.aborted)
        setNotice('Could not confirm the change. Retry the same request when connected.');
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setSaving(false);
      }
    }
  }

  return (
    <section
      className="settings-type-form settings-menu-default max-w-xl"
      aria-label={t('Menu default for new computers')}
    >
      <h3 className="font-semibold">{t('On other computers')}</h3>
      <p className="text-sm text-steel">
        {t(
          'Your default applies when you sign in to this service on a computer where you haven’t chosen a layout. Each computer keeps its own choices.',
        )}
      </p>
      <p>{saved ? t('Saved default ·') + ' ' + t(menuLabels[saved]) : t('No saved default')}</p>
      <div className="settings-form-actions flex-wrap" ref={group} onClickCapture={remember}>
        {pending ? (
          <button
            type="button"
            className="settings-button"
            disabled={saving}
            onClick={() => void save(pending.body.layout)}
          >
            {saving ? t('Saving…') : t('Retry original change')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="settings-button"
              disabled={layout === saved || saving}
              onClick={() => void save(layout)}
            >
              {t('Save as my default')}
            </button>
            {saved && saved !== layout && (
              <button type="button" className="settings-button" onClick={() => choose(saved)}>
                {t('Use my default here')}
              </button>
            )}
            {saved && (
              <button
                type="button"
                className="settings-button"
                disabled={saving}
                onClick={() => void save(null)}
              >
                {t('Clear my default')}
              </button>
            )}
          </>
        )}
      </div>
      {notice && (
        <p role="status" className="text-sm">
          {t(notice)}
        </p>
      )}
    </section>
  );
}
