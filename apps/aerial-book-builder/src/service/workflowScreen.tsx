import { useLayoutEffect, useState, type ComponentType } from 'react';

/**
 * The menu can load code without mounting the screen or requesting any user
 * data. Only the module is shared. A late resolution has no access to old props.
 */
export function workflowScreen<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  label: string | ((props: P) => string),
) {
  type Screen = { default: ComponentType<P> };
  let ready: Screen | undefined;
  let pending: Promise<Screen> | undefined;
  function getModule() {
    return (pending ??= load().then(
      (module) => (ready = module),
      (error) => {
        pending = undefined;
        throw error;
      },
    ));
  }
  function WorkflowScreen(props: P & { active?: boolean; visible?: boolean }) {
    // Both page conventions describe the same visibility in the tab strip.
    // Stop listening before the browser can deliver a late import to a hidden
    // first visit. A previously mounted page retains its form and scroll state.
    const active = props.active ?? props.visible ?? true;
    const [screen, setScreen] = useState<Screen | null | undefined>(() =>
      active ? ready : undefined,
    );
    useLayoutEffect(() => {
      if (!active || screen !== undefined) return;
      let live = true;
      void getModule().then(
        (next) => {
          if (live) setScreen(next);
        },
        () => {
          if (live) setScreen(null);
        },
      );
      return () => {
        live = false;
      };
    }, [active, screen]);

    if (screen) return <screen.default {...props} />;
    if (!active) return null;
    const name = typeof label === 'string' ? label : label(props);
    if (screen === undefined) return <p className="p-6 text-steel">Opening {name}…</p>;
    return (
      <p role="alert" className="p-6 text-warning">
        Could not open {name}.{' '}
        <button type="button" className="text-sky" onClick={() => setScreen(undefined)}>
          Try again
        </button>
      </p>
    );
  }
  return Object.assign(WorkflowScreen, {
    // A failed hint should be invisible. The next real visit can still retry.
    preload: () => getModule().catch(() => undefined),
  });
}
