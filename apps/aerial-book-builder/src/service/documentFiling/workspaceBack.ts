import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { ControlledSystem } from '../controlledClient';

export type PageBack = { page: ControlledSystem; run: () => void };
export const PageBackContext = createContext<Dispatch<SetStateAction<PageBack | null>> | null>(
  null,
);

// Only the visible page registers. An older page's cleanup cannot clear a newer visit.
export function usePageBack(page: ControlledSystem, enabled: boolean, action: () => void) {
  const publish = useContext(PageBackContext);
  const current = useRef(action);
  useLayoutEffect(() => {
    current.current = action;
  });
  useLayoutEffect(() => {
    if (!enabled || !publish) return;
    const entry = { page, run: () => current.current() };
    publish(entry);
    return () => publish((value) => (value === entry ? null : value));
  }, [enabled, page, publish]);
}
