import { createContext, useContext, useCallback, useState, useMemo } from 'react';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: number;
  message: string;
  type: ToastType;
  duration: number;
  action?: ToastAction;
}

interface AddToastOptions {
  message: string;
  type?: ToastType;
  duration?: number;
  action?: ToastAction;
}

type AddToastFn = {
  (message: string, type?: ToastType, duration?: number): void;
  (options: AddToastOptions): void;
};

interface ToastContextValue {
  toasts: Toast[];
  addToast: AddToastFn;
  removeToast: (id: number) => void;
  batchBarVisible: boolean;
  setBatchBarVisible: (v: boolean) => void;
}

let nextId = 0;

export const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

export function useToastState() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [batchBarVisible, setBatchBarVisible] = useState(false);

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast: AddToastFn = useCallback(
    (messageOrOptions: string | AddToastOptions, type?: ToastType, duration?: number) => {
      const id = ++nextId;

      if (typeof messageOrOptions === 'string') {
        const t = type ?? 'info';
        const ms = duration ?? (t === 'error' ? 8000 : 4000);
        setToasts((prev) => [...prev, { id, message: messageOrOptions, type: t, duration: ms }]);
        setTimeout(() => removeToast(id), ms);
      } else {
        const opts = messageOrOptions;
        const t = opts.type ?? 'info';
        const ms = opts.duration ?? (opts.action ? 8000 : t === 'error' ? 8000 : 4000);
        setToasts((prev) => [
          ...prev,
          {
            id,
            message: opts.message,
            type: t,
            duration: ms,
            action: opts.action,
          },
        ]);
        setTimeout(() => removeToast(id), ms);
      }
    },
    [removeToast],
  ) as AddToastFn;

  return useMemo(
    () => ({ toasts, addToast, removeToast, batchBarVisible, setBatchBarVisible }),
    [toasts, addToast, removeToast, batchBarVisible, setBatchBarVisible],
  );
}
