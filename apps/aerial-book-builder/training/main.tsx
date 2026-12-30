import { createRoot } from 'react-dom/client';
import { lazy, Suspense } from 'react';
import { Handheld, Unavailable } from '../src/handheld/Handheld';
import { App } from '../src/station/App';
import { Witness } from '../src/station/Witness';

const root = document.getElementById('root')!;
if (
  window.self !== window.top ||
  !isSecureContext ||
  location.pathname !== '/training/' ||
  location.search
) {
  history.replaceState(null, '', location.pathname);
  createRoot(root).render(
    <Handheld>
      <Unavailable label="Open the secure training page directly on your supervised device." />
    </Handheld>,
  );
} else {
  const witness = /^#witness=([A-F0-9]{32})\.(0|[1-9]\d?)\.(0|[1-9]|[12]\d)$/.exec(location.hash);
  const manual = /^#manual=([A-Z0-9][A-Z0-9._-]{0,30})$/.exec(location.hash);
  if (manual) {
    history.replaceState(null, '', location.pathname);
    document.title = 'UTEM · SOP';
    const StaffManual = lazy(() => import('../src/station/manual'));
    createRoot(root).render(
      <Handheld>
        <Suspense fallback={null}>
          <StaffManual id={manual[1]} />
        </Suspense>
      </Handheld>,
    );
  } else if (witness) {
    history.replaceState(null, '', location.pathname);
    createRoot(root).render(
      <Handheld>
        <Witness
          target={{ token: witness[1], member: Number(witness[2]), subject: Number(witness[3]) }}
        />
      </Handheld>,
    );
  } else
    createRoot(root).render(
      <Handheld>
        <App />
      </Handheld>,
    );
}
