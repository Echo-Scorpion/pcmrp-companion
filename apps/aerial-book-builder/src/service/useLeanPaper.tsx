import { useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { LeanOwner } from './leanClient';

export function useLeanPaper(owner: LeanOwner) {
  const [sheets, setSheets] = useState<ReactNode>(null);
  const paper = useRef<HTMLElement>(null);
  async function withPaper<T>(
    children: ReactNode,
    verify: (signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
    output: () => Promise<T>,
  ): Promise<T> {
    await verify(signal);
    signal.throwIfAborted();
    if (document.querySelector('body > .lean-paper'))
      throw new Error('Finish the other print job first.');
    // Keep the verified template and language even if controls change while the images decode.
    flushSync(() => setSheets(children));
    try {
      const sheet = paper.current;
      if (!sheet) throw new Error('Reopen the preview before printing.');
      await Promise.all(Array.from(sheet.querySelectorAll('img'), (img) => img.decode()));
      await document.fonts.ready;
      signal.throwIfAborted();
      if (!owner.valid()) {
        owner.lost();
        throw new Error('Reopen Procedures to check your access.');
      }
      for (const box of sheet.querySelectorAll<HTMLElement>('[data-fit]')) {
        if (box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1)
          throw new Error(
            'This layout is too small for the selected content. Choose a larger template or shorten the card.',
          );
      }
      return await output();
    } finally {
      if (!signal.aborted) flushSync(() => setSheets(null));
    }
  }
  const portal =
    sheets &&
    createPortal(
      <article ref={paper} className="lean-paper" aria-hidden="true">
        {sheets}
      </article>,
      document.body,
    );
  return { withPaper, portal };
}
