import { useContext, useMemo, type ReactNode } from 'react';
import type { LeanOwner } from '../leanClient';
import { LocalModels } from './useModel';
import { writingPack } from './writingPack';
import { localNarrator, voiceAvailable } from './narrationPack';
import { LocalVoice } from '../procedureMediaStudio/packDictation';

export function OfflineWriting({ owner, children }: { owner: LeanOwner; children: ReactNode }) {
  const models = useContext(LocalModels);
  const available = useMemo(() => [...models, writingPack(owner)], [models, owner]);
  const voice = useMemo(
    () =>
      owner.supervise
        ? {
            id: JSON.stringify([owner.context.instance_id, owner.context.actor_sid]),
            valid: () => owner.supervise && owner.valid(),
            available: (language: string) => voiceAvailable(owner, language),
            narrate: localNarrator(owner),
          }
        : undefined,
    [owner],
  );
  return (
    <LocalModels.Provider value={available}>
      <LocalVoice.Provider value={voice}>{children}</LocalVoice.Provider>
    </LocalModels.Provider>
  );
}
