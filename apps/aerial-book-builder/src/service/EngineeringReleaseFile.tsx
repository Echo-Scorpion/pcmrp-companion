import { useEffect, useRef, useState } from 'react';
import { sidecarCall } from '../hooks/useSidecar';
import type { BomAuthority } from './engineeringBomAnalysisClient';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type { ReviewQueueEntry } from './generated/types.gen';

export function EngineeringReleaseFile({
  authority,
  approval,
  lineCount,
}: {
  authority: BomAuthority;
  approval: Pick<
    ReviewQueueEntry,
    'parent_part_number' | 'revision' | 'source_fingerprint' | 'source_revision'
  >;
  lineCount: number;
}) {
  const {
    revision,
    source_fingerprint: fingerprint,
    source_revision: series,
    parent_part_number: parent,
  } = approval;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), [parent, fingerprint, revision, authority]);
  async function save() {
    if (!revision || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setNotice('');
    try {
      const receipt = await readBomWorkspace(
        authority,
        {
          action: 'release_file',
          parent_part_number: parent,
          source_revision: series,
          expected_revision: revision,
          source_fingerprint: fingerprint,
        },
        controller.signal,
      );
      const bytes = Uint8Array.from(atob(receipt.file_base64), (c) => c.charCodeAt(0));
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (c) =>
        c.toString(16).padStart(2, '0'),
      ).join('');
      if (
        hash !== receipt.sha256 ||
        receipt.revision !== revision ||
        receipt.parent_part_number !== parent ||
        receipt.source_fingerprint !== fingerprint ||
        receipt.line_count !== lineCount
      )
        throw new Error('The file differs from the approved BOM. Reopen Engineering.');
      controller.signal.throwIfAborted();
      const result = await sidecarCall<{ saved: boolean }>('service.engineering.save-release', {
        encoded: receipt.file_base64,
        part: parent,
        revision: receipt.revision,
      });
      if (!controller.signal.aborted && result.saved)
        setNotice('Saved ' + receipt.line_count + ' approved occurrences for ' + parent + '.');
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(error instanceof Error ? error.message : 'The import file could not be saved.');
    } finally {
      if (task.current === controller) {
        task.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <div className="bom-release-file">
      <button type="button" disabled={busy} onClick={() => void save()}>
        {busy ? 'Preparing approved file…' : 'Download approved component file'}
      </button>
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
