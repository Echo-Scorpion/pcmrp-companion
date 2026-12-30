import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { SopReviewers } from '../service/generated/types.gen';
import { MobileIssue, readReview, type Issue } from './requests';
import { PhoneProblem, type Phone } from '../capture/requests';

const lifetime = 15 * 60 * 1000;

export function usePrivateDraft(
  access: SopReviewers,
  active: RefObject<AbortController | null>,
  clear: (issue?: Issue) => void,
  phone?: Phone,
  completed?: (revision: string) => void,
) {
  const [masked, hide] = useState(document.hidden);
  const [retry, again] = useState(false);
  const renew = useRef<AbortController | null>(null);
  const deadline = useRef(Date.now() + lifetime);

  function touch() {
    if (!masked && !document.hidden) deadline.current = Date.now() + lifetime;
  }
  async function check() {
    if (renew.current || document.hidden) return;
    if (Date.now() >= deadline.current) return clear('expired');
    const controller = new AbortController();
    renew.current = controller;
    again(false);
    try {
      if (phone) {
        const view = await phone.refresh(controller.signal);
        controller.signal.throwIfAborted();
        if (view.saved_revision) return completed?.(view.saved_revision);
      }
      const refreshed = await readReview(undefined, controller.signal, access.context);
      controller.signal.throwIfAborted();
      if (JSON.stringify(access) !== JSON.stringify(refreshed)) return clear('access');
      if (!document.hidden) hide(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        (error instanceof MobileIssue && error.code === 'retry') ||
        (error instanceof PhoneProblem && !error.locked)
      )
        again(true);
      else clear('access');
    } finally {
      if (renew.current === controller) renew.current = null;
    }
  }

  useLayoutEffect(() => {
    function suspend() {
      hide(true);
      if (document.hidden) {
        active.current?.abort();
        renew.current?.abort();
        renew.current = null;
      } else void check();
    }
    const leave = () => {
      active.current?.abort();
      renew.current?.abort();
      clear();
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', suspend);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', suspend);
    };
  });
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (Date.now() >= deadline.current) clear('expired');
    }, 1000);
    return () => clearInterval(timer);
  }, [clear]);
  useEffect(
    () => () => {
      active.current?.abort();
      renew.current?.abort();
    },
    [active],
  );
  return { masked, retry, check, touch };
}
