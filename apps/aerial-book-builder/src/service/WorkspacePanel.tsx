import { Component, useEffect, useRef, type ComponentPropsWithRef, type ReactNode } from 'react';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { useUiText } from './interfaceLanguage';

type PanelProps = {
  region: ComponentPropsWithRef<'div'>;
  children: ReactNode;
};

// Keep the existing panel element, its focus target and the other mounted
// screens intact. Retrying remounts just this view, never a pending command.
export function WorkspacePanel({ region, children }: PanelProps) {
  return (
    <div {...region}>
      <ScreenBoundary visible={region.role === 'group'}>{children}</ScreenBoundary>
    </div>
  );
}

class ScreenBoundary extends Component<
  { visible: boolean; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    // An error message or component stack can contain employee or part data.
    // The shared desktop has no dependency on the classic sidecar error log.
    return this.props.visible ? (
      <ScreenRetry retry={() => this.setState({ failed: false })} />
    ) : null;
  }
}

function ScreenRetry({ retry }: { retry: () => void }) {
  const t = useUiText();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) button.current?.focus();
  }, []);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-6">
      <div className="mx-auto mt-4 max-w-lg rounded-xl border border-warning/40 bg-surface-1 p-6">
        <div role="alert">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <CircleAlert aria-hidden size={22} className="shrink-0 text-warning" />
            {t('This screen couldn’t load')}
          </h2>
          <p className="mt-3 text-sm text-lift">
            {t(
              'Try opening it again or use the menu to switch screens. You may need to re-enter unsaved changes.',
            )}
          </p>
          <p className="mt-2 text-sm text-steel">
            {t('If you just sent an update, check its status before sending it again.')}
          </p>
        </div>
        <button type="button" className="settings-button mt-5" onClick={retry} ref={button}>
          <RefreshCw size={16} aria-hidden />
          {t('Try again')}
        </button>
      </div>
    </div>
  );
}
