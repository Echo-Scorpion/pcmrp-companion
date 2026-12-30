import { useUiText, type UiKey } from '../interfaceLanguage';
import { useLayoutEffect, useRef, useState } from 'react';
import { scanStills, suggestionLimit, type Suggestion } from './scanStills';
import type { Video } from './video';

export function useStillSuggestions(video: Video) {
  const t = useUiText();
  const pending = useRef<AbortController | null>(null);
  const [busy, progress] = useState('');
  const [message, report] = useState<UiKey | ''>('');
  const [items, suggest] = useState<Suggestion[]>([]);
  const [selected, select] = useState<number>();
  const limit = suggestionLimit(video);

  useLayoutEffect(() => () => pending.current?.abort(), [video]);

  async function find() {
    if (pending.current || limit || items.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    report('');
    progress(t('Opening pictures…'));
    try {
      const found = await scanStills(video, signal, progress, t);
      if (signal.aborted) return;
      suggest(found);
      if (!found.length)
        report(
          'No clear scene changes found. Choose frames by hand with the slider or Frame seconds.',
        );
    } catch {
      if (!signal.aborted)
        report(
          'Could not finish checking this video. Choose frames by hand or try a shorter video.',
        );
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!signal.aborted) progress('');
    }
  }

  function stop() {
    pending.current?.abort();
    pending.current = null;
    progress('');
    report('Search stopped. You can keep choosing frames by hand.');
  }

  function dismiss(at?: number) {
    suggest(at === undefined ? [] : items.filter((item) => item.at !== at));
    if (at === undefined || at === selected) select(undefined);
  }

  return {
    limit: limit ? t(limit) : undefined,
    busy,
    message: message ? t(message) : '',
    items,
    selected,
    select,
    find,
    stop,
    dismiss,
  };
}
