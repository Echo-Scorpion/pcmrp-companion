import { useLayoutEffect, useRef, useState } from 'react';
import { seek, type Video } from './video';

type Cursor = { time: number; state: 'seeking' | 'playing' | 'ready' | 'failed' };

export function usePreview(video: Video | null) {
  const [cursor, setCursor] = useState<Cursor>({ time: 0, state: 'ready' });
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  async function select(time: number, end?: number) {
    if (!video) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const { frame } = video;
    let next = 0;
    signal.addEventListener(
      'abort',
      () => {
        cancelAnimationFrame(next);
        frame.pause();
      },
      { once: true },
    );
    setCursor({ time, state: 'seeking' });
    try {
      await seek(frame, time, signal);
      signal.throwIfAborted();
      if (end === undefined) {
        setCursor({ time, state: 'ready' });
        return;
      }
      const stop = end;
      await frame.play();
      function tick() {
        if (signal.aborted) return;
        if (frame.ended || frame.error || frame.currentTime >= stop) {
          frame.pause();
          setCursor({ time: frame.currentTime, state: frame.error ? 'failed' : 'ready' });
          return;
        }
        setCursor({ time: frame.currentTime, state: 'playing' });
        next = requestAnimationFrame(tick);
      }
      tick();
    } catch {
      if (!signal.aborted) setCursor({ time, state: 'failed' });
    }
  }

  function pause() {
    request.current?.abort();
    setCursor({ time: video?.frame.currentTime ?? 0, state: 'ready' });
  }
  return { ...cursor, select, pause };
}
