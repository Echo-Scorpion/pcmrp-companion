import { useEffect, useRef, useState } from 'react';
import { sameContext } from '../../lib/remoteProtocol';
import { configureCompanyCatalog } from '../client';
import { useUiText } from '../interfaceLanguage';
import type { CatalogChange } from '../generated/types.gen';

export function useCatalogSave(refresh: () => Promise<void>) {
  const t = useUiText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const pending = useRef<{ id: string; key: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function save(body: CatalogChange) {
    if (active.current) return false;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    const key = JSON.stringify(body);
    const id = key === pending.current?.key ? pending.current.id : crypto.randomUUID();
    pending.current = { id, key };
    try {
      const result = await configureCompanyCatalog({
        body,
        headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': id },
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      if (result.response?.status === 409) {
        setConflict(true);
        return false;
      }
      const data = result.data;
      if (
        !data ||
        data.contract !== 'companion-v1' ||
        !sameContext(data.context, body.expected_context) ||
        BigInt(data.revision) !== BigInt(body.expected_revision) + 1n
      )
        throw new Error();
      await refresh();
      controller.signal.throwIfAborted();
      pending.current = null;
      return true;
    } catch {
      if (!controller.signal.aborted)
        setError(t('Could not confirm the saved list. Refresh or retry this change.'));
      return false;
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return { busy, error, setError, conflict, setConflict, save };
}
