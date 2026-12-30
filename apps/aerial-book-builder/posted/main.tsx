import { createRoot } from 'react-dom/client';
import { Handheld, Unavailable } from '../src/handheld/Handheld';
import { App } from '../src/posted/App';
import { Board } from '../src/posted/Board';
import { destination } from '../src/posted/reader';

const root = document.getElementById('root')!;
const initial = location.search ? null : destination(location.hash);
const board = location.search ? null : /^#matrix=([A-F0-9]{32})$/.exec(location.hash);
history.replaceState(null, '', location.pathname);
if (
  window.self !== window.top ||
  !isSecureContext ||
  location.pathname !== '/posted/' ||
  (!initial && !board)
) {
  createRoot(root).render(
    <Handheld>
      <Unavailable label="Scan the full visitor code to open an approved procedure on the secure site." />
    </Handheld>,
  );
} else {
  createRoot(root).render(
    <Handheld>{initial ? <App initial={initial} /> : <Board token={board![1]} />}</Handheld>,
  );
}
