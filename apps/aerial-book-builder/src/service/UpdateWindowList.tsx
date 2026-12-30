import type { UpdateWindow } from './updateWindows';

export function UpdateWindowList({
  windows,
  onReturn,
}: {
  windows: UpdateWindow[];
  onReturn: (value: UpdateWindow) => void;
}) {
  return (
    <section className="desktop-window-list" aria-label="Open windows for this Windows sign-in">
      <strong>Open in this Windows sign-in</strong>
      <ul>
        {windows.map((entry, i) => {
          const name = entry.mode === 'practice' ? 'UTEM-Practice' : 'Companion';
          const number =
            windows.slice(0, i).filter((other) => other.mode === entry.mode).length + 1;
          const label =
            name +
            (windows.filter((other) => other.mode === entry.mode).length > 1 ? ' ' + number : '');
          return (
            <li key={entry.token}>
              <span>{label}</span>
              {entry.current ? (
                <span>This window</span>
              ) : (
                <button
                  type="button"
                  aria-label={'Return to ' + label}
                  onClick={() => onReturn(entry)}
                >
                  Return
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p>Other windows may be open. Save and close each one yourself.</p>
    </section>
  );
}
