import { CheckCircle, XCircle, Info, X } from 'lucide-react';
import { useToast } from '../hooks/useToast.ts';
import type { ToastType } from '../hooks/useToast.ts';

const ICON_MAP: Record<ToastType, typeof CheckCircle> = {
  success: CheckCircle,
  error: XCircle,
  info: Info,
};

const COLOR_MAP: Record<ToastType, string> = {
  success: 'border-success text-success',
  error: 'border-error text-error',
  info: 'border-info text-info',
};

interface ToastContainerProps {
  batchBarVisible?: boolean;
}

export function ToastContainer({ batchBarVisible = false }: ToastContainerProps) {
  const { toasts, removeToast } = useToast();

  if (toasts.length === 0) return null;

  return (
    <div
      className={`fixed right-4 z-50 flex flex-col gap-2 max-w-sm transition-[bottom] duration-200 ${batchBarVisible ? 'bottom-20' : 'bottom-4'}`}
    >
      {toasts.map((toast) => {
        const Icon = ICON_MAP[toast.type];
        const color = COLOR_MAP[toast.type];
        return (
          <div
            key={toast.id}
            className={`flex items-start gap-3 px-4 py-3 rounded-lg bg-surface-2
                        border-l-4 ${color} shadow-lg animate-toast-in`}
          >
            <Icon size={18} className="mt-0.5 shrink-0" />
            <p className="text-sm text-lift flex-1">{toast.message}</p>
            {toast.action && (
              <button
                onClick={() => {
                  toast.action!.onClick();
                  removeToast(toast.id);
                }}
                className="text-xs font-semibold text-sky hover:text-sky/80 cursor-pointer whitespace-nowrap"
              >
                {toast.action.label}
              </button>
            )}
            <button
              onClick={() => removeToast(toast.id)}
              className="text-steel hover:text-lift cursor-pointer shrink-0"
              aria-label="Dismiss"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
