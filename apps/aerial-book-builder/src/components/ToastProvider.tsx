import type { ReactNode } from 'react';
import { ToastContext, useToastState } from '../hooks/useToast';
import { ToastContainer } from './Toast';

export function ToastProvider({ children }: { children: ReactNode }) {
  const state = useToastState();

  return (
    <ToastContext.Provider value={state}>
      {children}
      <ToastContainer batchBarVisible={state.batchBarVisible} />
    </ToastContext.Provider>
  );
}
