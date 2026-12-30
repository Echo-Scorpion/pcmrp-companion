import { useUiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { guideLabel } from './guideLabel';
import { useContext } from 'react';
import { CircleHelp } from 'lucide-react';
import { systemCatalog, systemIds } from '../companySystems';
import { UserAccessContext } from '../userAccess';
import { systemAccessFor } from '../workspaceShortcuts';
import { GuideModeContext } from './guideMode';
import { recoveryFor, type RecoveryKey } from './recovery';

function requestHelp(detail: { pageOnly: true } | { recovery: RecoveryKey }) {
  window.dispatchEvent(new CustomEvent('companion:help', { detail }));
}

export function PageHelp({ title }: { title: string }) {
  const t = useUiText();
  const mode = useContext(GuideModeContext);
  const access = useContext(UserAccessContext);
  const system =
    title === 'My training' || title === 'My course'
      ? 'skills'
      : systemIds.find((id) => systemCatalog[id][0] === title);
  if (!mode || (system && !systemAccessFor(access).includes(system))) return null;
  const label = formatUi(t('Help for {page}'), { page: guideLabel(t, title) });
  return (
    <button
      type="button"
      className="guide-page-help"
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      onClick={() => requestHelp({ pageOnly: true })}
    >
      <CircleHelp size={17} aria-hidden="true" />
      <span>{t('Help')}</span>
    </button>
  );
}

export function RecoveryHelp({ topic }: { topic: RecoveryKey }) {
  const t = useUiText();
  const access = useContext(UserAccessContext);
  const target = recoveryFor(topic);
  if (!target) return null;
  // The optional warning keys follow trouble-<system>. Keep the lesson catalog
  // lazy here. The reader also checks the actual destination before opening it.
  if (
    topic.startsWith('trouble-') &&
    (!systemAccessFor(access).some((id) => topic === 'trouble-' + id) ||
      (topic === 'trouble-skills' && !access?.systems?.supervised.includes('skills')))
  )
    return null;
  return (
    <button
      className="guide-recovery-help"
      type="button"
      aria-haspopup="dialog"
      onClick={() => requestHelp({ recovery: topic })}
    >
      <CircleHelp size={15} aria-hidden="true" /> {t(target.button)}
    </button>
  );
}
