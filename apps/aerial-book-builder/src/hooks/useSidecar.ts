import { invoke } from '@tauri-apps/api/core';
import { afterWrite } from '../lib/sidecarCache';

export async function sidecarCall<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const result = await invoke<T>('sidecar_call', { method, params });
  afterWrite(method);
  return result;
}
