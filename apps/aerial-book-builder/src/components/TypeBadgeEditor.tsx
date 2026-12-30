import { useState, useRef, useLayoutEffect, useId, useCallback, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import type { PartType } from '../types';

interface TypeBadgeEditorProps {
  partNumber: string;
  currentType: string;
  partTypes: PartType[];
  onOverride: (partNumber: string, newType: string) => void | Promise<void>;
}

// Keep the list clear of the window edges and the trigger, including when a
// long name wraps or the user resizes an already open desktop window.
function placeList(button: HTMLButtonElement, list: HTMLDivElement) {
  const rect = button.getBoundingClientRect();
  const { innerWidth: width, innerHeight: height } = window;
  if (
    !button.isConnected ||
    button.closest('[inert]') ||
    rect.bottom <= 0 ||
    rect.top >= height ||
    rect.right <= 0 ||
    rect.left >= width
  )
    return false;
  const pad = 8;
  const gap = 4;
  const above = rect.top - gap - pad,
    below = height - rect.bottom - gap - pad;
  const w = Math.max(0, Math.min(252, width - 2 * pad));
  list.style.width = w + 'px';
  list.style.left = Math.round(Math.max(pad, Math.min(rect.left, width - w - pad))) + 'px';
  const flip = above > below && below < Math.min(336, list.scrollHeight + 2);
  list.style.maxHeight = Math.floor(Math.max(0, Math.min(336, flip ? above : below))) + 'px';
  list.style.top = flip ? 'auto' : Math.ceil(rect.bottom) + gap + 'px';
  list.style.bottom = flip ? height - Math.floor(rect.top) + gap + 'px' : 'auto';
  return true;
}

type TypeOptionsProps = TypeBadgeEditorProps & {
  id: string;
  button: HTMLButtonElement;
  close: (restoreFocus?: boolean) => void;
};

function TypeOptions({
  id,
  button,
  close,
  partTypes,
  currentType,
  partNumber,
  onOverride,
}: TypeOptionsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const search = useRef({ text: '', at: 0 });
  const { addToast } = useToast();
  const selected = partTypes.findIndex((pt) => pt.name.toUpperCase() === currentType.toUpperCase());
  const focus = useCallback((index: number) => {
    const list = listRef.current;
    const option = list?.children[index];
    if (!list || !(option instanceof HTMLElement)) return;
    option.focus({ preventScroll: true });
    // Leave enough space to show the entire focus outline at either edge.
    // offsetTop and scrollTop can round to different pixels after a resize.
    const top = option.offsetTop - 4;
    const bottom = option.offsetTop + option.offsetHeight + 4;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current!;
    let frame = 0;
    const place = () => {
      if (!placeList(button, list)) {
        close();
        return;
      }
      const active = Array.from(list.children).indexOf(document.activeElement!);
      focus(active < 0 ? Math.max(0, selected) : active);
    };
    const reposition = (event: Event) => {
      if (event.target === list) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !list.contains(target) && !button.contains(target)) close();
    };
    place();
    const inert = new MutationObserver(() => {
      if (button.closest('[inert]')) close();
    });
    for (let parent = button.parentElement; parent; parent = parent.parentElement)
      inert.observe(parent, { attributeFilter: ['inert'] });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      cancelAnimationFrame(frame);
      inert.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, [button, close, focus, selected, partTypes]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    const key = event.key;
    if (key === 'Escape' || key === 'Tab') {
      if (key === 'Escape') event.preventDefault();
      close(true);
      return;
    }
    const current = Array.from(event.currentTarget.children).indexOf(event.target as Element);
    const end = partTypes.length - 1;
    let next = current;
    if (key === 'ArrowUp') next = Math.max(0, current - 1);
    else if (key === 'ArrowDown') next = Math.min(end, current + 1);
    else if (key === 'Home') next = 0;
    else if (key === 'End') next = end;
    else if (key.length === 1 && key !== ' ' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const char = key.toUpperCase();
      const query = (event.timeStamp - search.current.at < 600 ? search.current.text : '') + char;
      const find = (prefix: string) =>
        partTypes.findIndex((pt) => pt.name.toUpperCase().startsWith(prefix));
      next = find(query);
      search.current = { text: next < 0 ? char : query, at: event.timeStamp };
      if (next < 0) next = find(char);
    } else return;
    event.preventDefault();
    focus(next);
  }

  const choose = async (name: string) => {
    if (!button.isConnected || button.closest('[inert]')) {
      close();
      return;
    }
    close(true);
    try {
      await onOverride(partNumber, name);
    } catch {
      addToast({
        type: 'error',
        message: `Could not change the type for ${partNumber}. Check the current type and try again.`,
      });
    }
  };

  return createPortal(
    <div
      id={id}
      ref={listRef}
      role="listbox"
      aria-label={`Part type for ${partNumber}`}
      className="fixed z-50 overflow-y-auto overscroll-contain rounded-lg border border-surface-4 bg-surface-2 shadow-xl py-1"
      onKeyDown={navigate}
    >
      {partTypes.map((pt, i) => (
        <button
          key={pt.name}
          type="button"
          role="option"
          aria-selected={i === selected}
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            void choose(pt.name);
          }}
          className="flex w-full items-center gap-2 px-3 py-2 text-sm text-left text-lift hover:bg-surface-3 focus:bg-surface-4 focus:outline-2 focus:-outline-offset-2 focus:outline-sky cursor-pointer"
        >
          <span className="size-2.5 rounded-full shrink-0" style={{ backgroundColor: pt.color }} />
          <span className="grow min-w-0 whitespace-normal [overflow-wrap:anywhere]">{pt.name}</span>
          {i === selected && <Check aria-hidden size={14} className="shrink-0 text-sky" />}
        </button>
      ))}
    </div>,
    document.body,
  );
}

export function TypeBadgeEditor(props: TypeBadgeEditorProps) {
  const { currentType, partNumber, partTypes } = props;
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus = false) => {
    setAnchor(null);
    if (restoreFocus) button.current?.focus({ preventScroll: true });
  }, []);
  const current = partTypes.find(
    (pt) => pt.name.toUpperCase() === (currentType || '').toUpperCase(),
  );
  const color = current?.color || '#9EA7AD';
  const open = !!anchor && partTypes.length > 0;
  return (
    <div className="inline-block max-w-full">
      <button
        ref={button}
        type="button"
        data-type-trigger={partNumber}
        onClick={(e) => {
          e.stopPropagation();
          setAnchor(open ? null : e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            setAnchor(e.currentTarget);
          }
        }}
        className="inline-flex max-w-full items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide cursor-pointer hover:brightness-125 focus-visible:outline-2 focus-visible:outline-sky"
        style={{ backgroundColor: `${color}33`, color }}
        aria-label={`Change type for ${partNumber}`}
        aria-description={`Current type: ${currentType || 'Unspecified'}`}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? id : undefined}
        disabled={partTypes.length === 0}
        title={
          partTypes.length
            ? `Change type for ${partNumber} (${currentType || 'Unspecified'})`
            : 'No part types available'
        }
      >
        <span className="truncate">{currentType || 'N/A'}</span>
        <ChevronDown aria-hidden className="shrink-0" size={12} />
      </button>
      {open && anchor && (
        <TypeOptions
          {...props}
          currentType={currentType || ''}
          button={anchor}
          close={close}
          id={id}
        />
      )}
    </div>
  );
}
