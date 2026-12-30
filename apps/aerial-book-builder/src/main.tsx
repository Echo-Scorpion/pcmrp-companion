import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { ToastProvider } from './components/ToastProvider.tsx';
import { runtimeContext } from './pilot/runtime.ts';
import { LaunchSupport } from './service/LaunchSupport';

const root = createRoot(document.getElementById('root')!);
async function start() {
  let modeKnown = false;
  try {
    const context = await runtimeContext();
    modeKnown = true;
    const content =
      context.mode === 'service' || context.mode === 'practice'
        ? import('./service/ServiceApp.tsx').then(({ default: ServiceApp }) => (
            <ServiceApp
              instanceId={context.instanceId}
              practice={context.mode === 'practice'}
              detachedPreview={context.detachedPreview}
              desktopVersion={context.desktopVersion}
            />
          ))
        : context.mode === 'pilot'
          ? import('./pilot/PilotApp.tsx').then(({ default: PilotApp }) => (
              <PilotApp instanceId={context.instanceId} />
            ))
          : import('./App.tsx').then(({ default: App }) => (
              <ToastProvider>
                <App />
              </ToastProvider>
            ));
    root.render(<StrictMode>{await content}</StrictMode>);
  } catch {
    root.render(
      <main className="p-8" role="alert">
        <h1 className="text-xl font-bold mb-3">Application startup is unavailable</h1>
        <LaunchSupport cause={modeKnown ? 'launch' : 'mode'} />
      </main>,
    );
  } finally {
    document.getElementById('splash')?.remove();
  }
}
void start();
