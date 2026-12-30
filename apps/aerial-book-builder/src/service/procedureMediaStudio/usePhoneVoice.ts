import { useLayoutEffect, useRef, useState } from 'react';
import { openPhoneVoice, supportsPhoneVoice, type PhoneVoice, type VoiceUse } from './phoneVoice';

export function usePhoneVoice(enabled: boolean, language: string, use: VoiceUse = 'dictation') {
  const supported = enabled && supportsPhoneVoice(language, use);
  const pending = useRef<AbortController | null>(null);
  const [state, set] = useState<PhoneVoice | { preparing: AbortSignal } | 'failed'>();
  const loading =
    supported && typeof state === 'object' && 'preparing' in state && !state.preparing.aborted;
  const model = typeof state === 'object' && 'valid' in state ? state : undefined;
  const voice = supported && model?.valid() ? model : undefined;
  function release() {
    pending.current?.abort();
    pending.current = null;
    set(undefined);
  }
  useLayoutEffect(() => {
    if (!supported) return;
    function hidden() {
      if (document.hidden) release();
    }
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', release);
    return () => {
      pending.current?.abort();
      pending.current = null;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', release);
    };
  }, [supported, language, use]);

  async function prepare() {
    if (!supported || loading || voice || document.hidden) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    set({ preparing: controller.signal });
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const source = await openPhoneVoice(language, controller.signal, use);
      if (pending.current === controller && source.valid()) set(source);
      else source.release();
    } catch {
      if (pending.current === controller) {
        controller.abort();
        pending.current = null;
        set('failed');
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  return {
    supported,
    voice,
    prepare,
    release,
    loading,
    failed: supported && (state === 'failed' || (!!model && !voice)),
  };
}
