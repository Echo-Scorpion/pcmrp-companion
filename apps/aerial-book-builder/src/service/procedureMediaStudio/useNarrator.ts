import { useEffect, useState } from 'react';
import type { LeanOwner } from '../leanClient';
import { localNarrator, voiceAvailable } from '../procedureAi/narrationPack';
import type { LocalNarrator } from './automaticSteps';

// Do not expose a recorder control just because the screen has a video element.
// The app must have the pinned local pack for the source language.
export function useNarrator(owner: LeanOwner, language: string) {
  const { instance_id, actor_sid } = owner.context;
  const key = JSON.stringify([instance_id, actor_sid, language, owner.supervise]);
  const [checked, setChecked] = useState<{ key: string; ready: boolean }>();
  useEffect(() => {
    if (!owner.supervise || !owner.valid() || typeof OfflineAudioContext === 'undefined') return;
    let current = true;
    void voiceAvailable(owner, language).then((ready) => {
      if (current)
        setChecked((last) => (last?.key === key && last.ready === ready ? last : { key, ready }));
    });
    return () => {
      current = false;
    };
  }, [owner, language, key]);
  const narrator: LocalNarrator | undefined =
    checked?.key === key && checked.ready ? localNarrator(owner) : undefined;
  return narrator;
}
