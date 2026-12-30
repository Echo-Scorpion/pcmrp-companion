import type { ComponentType } from 'react';
import { Loader2 } from 'lucide-react';

type LoadingSize = 'sm' | 'md' | 'lg';

interface LoadingProps {
  /** sm = inline 14px, md = centered 24px, lg = full-page 32px */
  size?: LoadingSize;
  /** Optional label shown beside (sm) or below (md/lg) the spinner */
  label?: string;
  /** Override the default Loader2 icon (e.g. RefreshCw for refresh buttons) */
  icon?: ComponentType<{ size?: number; className?: string }>;
  /** Extra icon classes (e.g. "text-sky") */
  iconClassName?: string;
  className?: string;
}

const SIZE_MAP: Record<LoadingSize, number> = {
  sm: 14,
  md: 24,
  lg: 32,
};

/**
 * Shared loading spinner. Use sm for inline/button contexts,
 * md for centered section spinners, lg for full-page loading.
 */
export function Loading({
  size = 'md',
  label,
  icon: Icon = Loader2,
  iconClassName = '',
  className = '',
}: LoadingProps) {
  const iconSize = SIZE_MAP[size];

  if (size === 'sm') {
    return (
      <span className={`inline-flex items-center gap-1.5 ${className}`}>
        <Icon size={iconSize} className={`animate-spin ${iconClassName}`} />
        {label && <span className="text-xs text-steel">{label}</span>}
      </span>
    );
  }

  if (size === 'lg') {
    return (
      <div className={`flex flex-col items-center justify-center h-full gap-3 ${className}`}>
        <Icon size={iconSize} className={`animate-spin text-steel ${iconClassName}`} />
        {label && <p className="text-sm text-steel">{label}</p>}
      </div>
    );
  }

  // md (default)
  return (
    <div className={`flex items-center justify-center gap-3 py-8 ${className}`}>
      <Icon size={iconSize} className={`animate-spin text-steel ${iconClassName}`} />
      {label && <p className="text-sm text-steel">{label}</p>}
    </div>
  );
}
