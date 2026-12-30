import { useUiText } from './interfaceLanguage';
import { UiFailure } from './interfaceLanguage/issue';
import { kanban } from './kanbanClient';
import type { LeanOwner } from './leanClient';
import { useLeanData } from './leanHooks';
import { LeanHeading, LeanLoading, LeanQr } from './LeanShared';
import { verifyPrintedCode } from './procedureFeedback/paper';
import './kanbanPhone.css';

async function readPhone(owner: LeanOwner, _query: object, signal: AbortSignal) {
  const {
    phone_url: url,
    phone_grid: grid,
    access,
  } = await kanban.desk(owner, { view: 'phone' }, signal);
  if (!url && !grid) return { available: false as const };
  if (
    !access?.policy ||
    !url ||
    !grid ||
    url.length > 136 ||
    !/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/capture\/#kanban$/.test(url) ||
    new URL(url).href !== url
  )
    throw new UiFailure('The phone code could not be verified. Reopen Kanban.');
  await verifyPrintedCode(
    url,
    grid,
    new UiFailure('The phone code could not be verified. Reopen Kanban.'),
  );
  signal.throwIfAborted();
  if (!owner.valid() || !owner.supervise)
    throw new UiFailure('The phone code could not be verified. Reopen Kanban.');
  return { available: true as const, url, grid };
}

export function KanbanPhone({ owner, close }: { owner: LeanOwner; close: () => void }) {
  const t = useUiText();
  const view = useLeanData(owner, readPhone, {}, owner.supervise);
  if (!owner.supervise) return null;
  return (
    <>
      <LeanHeading title={t('Edit on phone')} back={close} />
      <div className="lean-body lean-stack">
        {!view.data ? (
          <LeanLoading {...view} />
        ) : !view.data.available ? (
          <p className="lean-note">
            {t(
              'The staff phone site is unavailable. Ask your administrator about Windows access or edit the card here.',
            )}
          </p>
        ) : (
          <section className="lean-panel lean-stack">
            <h3>{t('Open Kanban on a staff phone')}</h3>
            <p>
              {t(
                'Scan with your camera on the staff network. Check the address, then use your own Windows account. This code grants no access.',
              )}
            </p>
            <div className="kb-phone-code">
              <LeanQr grid={view.data.grid} label={t('Open Kanban on a staff phone')} />
            </div>
            <code>{view.data.url}</code>
            <p>
              {t(
                'Create one card, enter an existing ID or scan a printed label. Review and print at a workstation after saving.',
              )}
            </p>
          </section>
        )}
      </div>
    </>
  );
}
