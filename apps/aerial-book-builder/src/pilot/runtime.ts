import { isTauri } from '@tauri-apps/api/core';
import { sidecarCall } from '../hooks/useSidecar';
import { isDesktopVersion } from '../lib/desktopVersion';

export type RuntimeContext =
  | { mode: 'production'; enrolled: false; instanceId: null }
  | { mode: 'pilot'; enrolled: boolean; instanceId: string | null }
  | {
      mode: 'service' | 'practice';
      enrolled: boolean;
      instanceId: string | null;
      desktopVersion?: string;
      detachedPreview?: true;
    };

/** Select authority once at startup, before mounting any domain hooks. */
export async function runtimeContext(): Promise<RuntimeContext> {
  if (!isTauri()) return { mode: 'production', enrolled: false, instanceId: null };
  const value = await sidecarCall<RuntimeContext>('runtime.context');
  const keys = value && Object.keys(value).sort().join();
  const companion = value && (value.mode === 'service' || value.mode === 'practice');
  if (
    value &&
    (keys === 'enrolled,instanceId,mode' ||
      (companion &&
        (keys === 'desktopVersion,enrolled,instanceId,mode' ||
          (keys === 'desktopVersion,detachedPreview,enrolled,instanceId,mode' &&
            value.mode === 'practice' &&
            value.detachedPreview === true)) &&
        isDesktopVersion(value.desktopVersion))) &&
    ((value.mode === 'production' && value.enrolled === false && value.instanceId === null) ||
      ((value.mode === 'pilot' || companion) &&
        ((value.enrolled === false && value.instanceId === null) ||
          (value.enrolled === true &&
            typeof value.instanceId === 'string' &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
              value.instanceId,
            )))))
  )
    return value;
  throw new Error('Unrecognized application mode');
}
