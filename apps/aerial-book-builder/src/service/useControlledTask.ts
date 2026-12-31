import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { messageFor } from './controlledClient';

export function useControlledTask() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const visible = useRef(false);
  useLayoutEffect(() => {
    visible.current = true;
    return () => {
      visible.current = false;
      const task = inFlight.current;
      if (!task) return;
      inFlight.current = null;
      task.abort();
      setBusy(false);
    };
  }, []);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (!visible.current || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setError('');
    try {
      await operation(controller.signal);
    } catch (problem) {
      if (!controller.signal.aborted) setError(messageFor(problem));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  }
  function cancel() {
    inFlight.current?.abort();
  }
  return { run, busy, error, setError, cancel };
}

export const ControlledActivation = createContext<{
  active: boolean;
  markDirty?: (changed: boolean) => void;
}>({ active: true });
type Load<T> = { data?: T; error?: string };

// Print CSS targets the body, outside the hidden panel. Detach synchronously
// on cancellation even if a font, image or PDF is still being prepared.
export function openPrintSheet(signal: AbortSignal, clear: () => void) {
  signal.throwIfAborted();
  const sheet = document.createElement('article');
  // Only a freshly verified, fully rendered sheet receives the print class.
  sheet.hidden = true;
  sheet.setAttribute('aria-hidden', 'true');
  document.body.append(sheet);
  function close() {
    signal.removeEventListener('abort', close);
    sheet.remove();
    clear();
  }
  signal.addEventListener('abort', close, { once: true });
  return { sheet, close };
}

// An activation is issued outside Activity. Never expose a previous read on
// the first render back, even before the layout effect starts its request.
export function useControlledLoad<T>(read: (signal: AbortSignal) => Promise<T>) {
  const activation = useContext(ControlledActivation);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load<T> & { activation: typeof activation; attempt: number }>();
  const [start] = useState(() => read);
  useLayoutEffect(() => {
    if (!activation.active) return;
    const controller = new AbortController();
    void start(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setLoad({ activation, attempt, data });
      },
      (problem) => {
        if (!controller.signal.aborted)
          setLoad({ activation, attempt, error: messageFor(problem) });
      },
    );
    return () => controller.abort();
  }, [start, activation, attempt]);
  const current =
    load && load.activation === activation && load.attempt === attempt ? load : undefined;
  return {
    data: current?.data,
    error: current?.error,
    retry: () => setAttempt((n) => n + 1),
  };
}
