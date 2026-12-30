import { useState, useCallback, useRef, useEffect } from 'react';
import { Copy, ClipboardCheck } from 'lucide-react';

interface CopyableTextProps {
  text: string;
  className?: string;
  children?: React.ReactNode;
  /** Reserve an always-visible button in narrow columns, without a floating confirmation. */
  compact?: boolean;
}

export function CopyableText({ text, className = '', children, compact }: CopyableTextProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(false), 1500);
      });
    },
    [text],
  );

  const buttonStyle = compact
    ? 'flex h-6 w-6 items-center justify-center focus-visible:outline-2 focus-visible:outline-sky'
    : 'opacity-0 group-hover/copy:opacity-100 p-0.5';

  return (
    <span className={`group/copy inline-flex items-center gap-1 ${className}`}>
      {children ?? text}
      <button
        type="button"
        onClick={handleCopy}
        className={`relative shrink-0 rounded hover:bg-surface-3 cursor-pointer transition-opacity duration-150 ${buttonStyle}`}
        title="Copy to clipboard"
        aria-label={`Copy ${text}`}
      >
        {copied ? (
          <ClipboardCheck size={12} className="text-success" />
        ) : (
          <Copy size={12} className="text-steel" />
        )}
        {copied && !compact && (
          <span
            className="absolute -top-6 left-1/2 -translate-x-1/2 px-1.5 py-0.5
                           bg-surface-3 text-lift text-[10px] rounded whitespace-nowrap
                           shadow-md pointer-events-none"
          >
            Copied!
          </span>
        )}
      </button>
      {compact && (
        <span aria-live="polite" className="sr-only">
          {copied ? 'Copied!' : ''}
        </span>
      )}
    </span>
  );
}
