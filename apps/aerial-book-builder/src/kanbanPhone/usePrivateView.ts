import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { checkSession, PhoneIssue, verifyCurrent, type Notice, type PhoneView } from './requests';

const lifetime = 15 * 60 * 1000;

// Hide supplier fields as soon as the browser leaves. A camera picker can hide
// the document too, so preserve its file input until the account is rechecked.
export function usePrivateView(
  view: PhoneView,
  active: RefObject<AbortController | null>,
  pending: boolean,
  close: (issue?: Notice) => void,
) {
  const [masked, hide] = useState(document.hidden);
  const [retry, again] = useState(false);
  const deadline = useRef(Date.now() + lifetime);
  const refresh = useRef<AbortController | null>(null);
  const touch = () => {
    if (!document.hidden && !masked) deadline.current = Date.now() + lifetime;
  };
  async function renew() {
    if (refresh.current || document.hidden) return;
    if (Date.now() >= deadline.current) return close('expired');
    const controller = new AbortController();
    refresh.current = controller;
    again(false);
    try {
      // An uncertain write may already have replaced this revision. Keep only
      // its exact verification button available until the receipt arrives.
      if (pending) await checkSession(controller.signal, view.context);
      else await verifyCurrent(view, controller.signal);
      controller.signal.throwIfAborted();
      if (!document.hidden) hide(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PhoneIssue && error.code !== 'retry') close(error.code);
      else again(true);
    } finally {
      if (refresh.current === controller) refresh.current = null;
    }
  }
  useLayoutEffect(() => {
    function visibility() {
      hide(true);
      if (document.hidden) {
        active.current?.abort();
        refresh.current?.abort();
        refresh.current = null;
      } else void renew();
    }
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  });
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (Date.now() >= deadline.current) close('expired');
    }, 1000);
    return () => clearInterval(timer);
  }, [close]);
  useEffect(
    () => () => {
      active.current?.abort();
      refresh.current?.abort();
    },
    [active],
  );
  return { masked, retry, renew, touch };
}
