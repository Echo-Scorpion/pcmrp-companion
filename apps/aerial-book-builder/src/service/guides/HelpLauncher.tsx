import { useUiText, useUiLanguage } from '../interfaceLanguage';
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp, GraduationCap, Moon, Sun, X } from 'lucide-react';
import { UserAccessContext } from '../userAccess';
import type { Shortcut } from '../workspaceShortcuts';
import { guideAccessFor, type GuideAccess } from './guideAccess';
import type { GuidePage } from './guide';
import { GuideModeContext, type GuideMode } from './guideMode';
import { helpRequest, type HelpRequest } from './recovery';
import './helpLauncher.css';

const Library = lazy(() => import('./GuideLibrary'));

type LauncherProps = {
  placement?: 'toolbar' | 'sidebar';
  className?: string;
};

export function HelpLauncher({ placement = 'toolbar', className }: LauncherProps) {
  const t = useUiText();
  const launcher = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = launcher.current;
    return () => {
      // The first employee preference can arrive just after Escape returned
      // focus. A different navigation layout mounts a new copy of this button.
      if (!button || document.activeElement !== button) return;
      const menu = button.closest('nav');
      queueMicrotask(() => {
        if (!menu?.isConnected || document.activeElement !== document.body) return;
        if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
        menu.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="F1"]')?.focus({
          preventScroll: true,
        });
      });
    };
  }, []);
  return (
    <button
      ref={launcher}
      type="button"
      title={t('Documentation & Tutorials') + ' (F1)'}
      aria-label={t('Documentation & Tutorials')}
      aria-keyshortcuts="F1"
      aria-haspopup="dialog"
      className={className ?? 'workspace-nav-button workspace-help-link'}
      onClick={() => window.dispatchEvent(new Event('companion:help'))}
    >
      {placement === 'sidebar' ? (
        <>
          <GraduationCap size={18} aria-hidden="true" />
          <span>{t('Documentation')}</span>
          <kbd aria-hidden="true">F1</kbd>
        </>
      ) : (
        <>
          <CircleHelp size={17} aria-hidden="true" />
          <span>{t('Help')}</span>
        </>
      )}
    </button>
  );
}

// Keep the dialog mounted independently of the sidebar. A narrow window
// moves the button to the toolbar without losing a lesson or its playhead.
type DialogProps = {
  current: GuidePage;
  profile?: string;
  onShortcut?: (target: Shortcut) => void;
};
export function GuideDialog({ current, profile, onShortcut }: DialogProps) {
  const mode = useContext(GuideModeContext) ?? 'service';
  const access = useContext(UserAccessContext);
  const systems = guideAccessFor(profile ? access : null);
  return (
    <HelpRequests
      key={JSON.stringify([mode, profile])}
      grants={
        access &&
        JSON.stringify([
          systems,
          systems.duties,
          access.role,
          access.permissions,
          access.systems?.supervised,
        ])
      }
      mode={mode}
      current={current}
      profile={profile}
      systems={systems}
      onShortcut={onShortcut}
    />
  );
}

function HelpRequests({
  current,
  profile,
  mode,
  systems,
  grants,
  onShortcut,
}: DialogProps & {
  mode: GuideMode;
  systems: GuideAccess;
  grants: string | null;
}) {
  const t = useUiText();
  const language = useUiLanguage();
  const [request, setRequest] = useState<HelpRequest | null>(null);
  const [previousGrants, setPreviousGrants] = useState(grants);
  if (previousGrants !== grants) {
    // F1 works while the first grants load. A later change discards the
    // request as well as the article so restoring access cannot replay it.
    setPreviousGrants(grants);
    if (previousGrants !== null) setRequest(null);
  }
  const [light, setLight] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const open = request !== null;
  useEffect(() => {
    function help(event: Event) {
      setRequest(helpRequest(event instanceof CustomEvent ? event.detail : null));
    }
    function shortcut(event: KeyboardEvent) {
      if (event.key !== 'F1' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      event.preventDefault();
      if (!event.repeat) setRequest((previous) => previous ?? helpRequest());
    }
    window.addEventListener('companion:help', help);
    window.addEventListener('keydown', shortcut, true);
    return () => {
      window.removeEventListener('companion:help', help);
      window.removeEventListener('keydown', shortcut, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      // Resizing can replace the launcher while the tutorial remains open.
      // Wait for React to remove the portal before checking the fallback.
      if (
        opener.current &&
        (!opener.current.isConnected || document.activeElement === document.body)
      ) {
        document
          .querySelector<HTMLElement>('[aria-keyshortcuts="F1"]')
          ?.focus({ preventScroll: true });
      }
      opener.current = null;
      return;
    }
    const node = dialog.current!;
    opener.current = document.activeElement;
    node.showModal();
    return () => node.close();
  }, [open]);

  function dismiss() {
    // Close while the dialog is still in the document. Removing its portal
    // first would strand focus on the body instead of the operator’s field.
    dialog.current?.close();
    setRequest(null);
  }

  return open
    ? createPortal(
        <dialog
          ref={dialog}
          lang={language}
          dir={language === 'ar' ? 'rtl' : 'ltr'}
          className="guide-window"
          data-reading-theme={light ? 'light' : 'dark'}
          aria-label={t('Documentation & Tutorials')}
          onCancel={(event) => {
            event.preventDefault();
            dismiss();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (
              event.key === 'Escape' &&
              !event.nativeEvent.isComposing &&
              event.target instanceof HTMLInputElement
            ) {
              event.preventDefault();
              dismiss();
            }
          }}
        >
          <button
            className="guide-theme"
            aria-label={t('Light reading mode')}
            aria-pressed={light}
            title={t(light ? 'Read in dark mode' : 'Read in light mode')}
            type="button"
            onClick={() => setLight(!light)}
          >
            {light ? <Moon size={19} aria-hidden /> : <Sun size={19} aria-hidden />}
          </button>
          <button
            className="guide-dismiss"
            aria-label={t('Close help')}
            title={t('Close help') + ' (Esc)'}
            type="button"
            onClick={dismiss}
          >
            <X size={21} aria-hidden="true" />
          </button>
          <Suspense
            fallback={
              <p className="guide-loading" role="status">
                {t('Opening guides…')}
              </p>
            }
          >
            <Library
              key={JSON.stringify([request, grants])}
              workspaceMode={mode}
              systems={systems}
              request={request}
              dismiss={dismiss}
              onShortcut={onShortcut}
              current={current}
              profile={profile}
            />
          </Suspense>
        </dialog>,
        document.body,
      )
    : null;
}
