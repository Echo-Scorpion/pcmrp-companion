import { revisionName } from './bomRevisionLabel';
import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { BomPartPicker } from './BomPartPicker';
import { DirectCopyPreview } from './DirectCopyPreview';
import { openBom, type EngineeringBom } from './engineeringBomClient';
import { copyBomLines, type EditableLine } from './engineeringBomLines';
import type { BomCopyOrigin, InventoryResponse } from './generated/types.gen';

export function BomCopy({
  parent,
  count,
  owner,
  onAccessLost,
  disabled,
  onCopy,
}: {
  parent: string;
  count: number;
  owner: Pick<InventoryResponse, 'context' | 'role'>;
  onAccessLost: () => void;
  disabled: boolean;
  onCopy: (lines: EditableLine[], origin: BomCopyOrigin) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState('');
  const [source, setSource] = useState<EngineeringBom | null>(null);
  const [version, setVersion] = useState<'source' | 'draft'>('source');
  const [omitted, setOmitted] = useState(new Set<string>());
  const [individual, setIndividual] = useState(false);
  const [error, setError] = useState('');
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  function close() {
    task.current?.abort();
    setOpen(false);
    setSource(null);
    setOmitted(new Set());
    setIndividual(false);
    setVersion('source');
    setError('');
    setLoading('');
  }
  async function select(part: string) {
    task.current?.abort();
    setSource(null);
    setLoading('');
    setError('');
    if (part === parent) {
      setError('Choose a different parent to copy from.');
      return;
    }
    const read = new AbortController();
    task.current = read;
    setLoading(part);
    try {
      const result = await openBom({ context: owner.context, onAccessLost }, part, read.signal);
      if (!read.signal.aborted) {
        setSource(result);
        setOmitted(new Set());
        setIndividual(false);
        setVersion(!result.source_lines.length && result.draft ? 'draft' : 'source');
      }
    } catch (e) {
      if (!read.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not open this BOM.');
    } finally {
      if (!read.signal.aborted) setLoading('');
    }
  }
  const sourceLines = (version === 'draft' ? source?.draft?.lines : source?.source_lines) ?? [];
  const chosen = sourceLines.filter((line) => !omitted.has(line.line_id));
  function apply(replace: boolean) {
    if (!source || disabled || !chosen.length) return;
    const copied = copyBomLines(chosen);
    const draft = version === 'draft' ? source.draft : null;
    onCopy(copied, {
      source_part_number: source.parent_part_number,
      source_revision: source.source_revision,
      source_fingerprint: draft?.source_fingerprint ?? source.source_fingerprint,
      preliminary_revision: draft?.revision ?? 0,
      selected_line_ids: chosen.map((line) => line.line_id),
      target_line_ids: copied.map((line) => line.line_id),
      mode: replace ? 'replace' : 'append',
    });
    close();
  }
  return (
    <div className="bom-copy">
      <button
        type="button"
        className="settings-button"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Copy size={15} />
        Copy from BOM
      </button>
      {open && (
        <div className="bom-copy-panel" role="group" aria-label="Copy component lines">
          <BomPartPicker
            label="Copy component lines from"
            disabled={disabled}
            owner={owner}
            onAccessLost={onAccessLost}
            onPick={(row) => void select(row.partno)}
          />
          {loading && <p role="status">Opening {loading}…</p>}
          {error && <p role="alert">{error}</p>}
          {source && (
            <div>
              <label>
                Copy from revision
                <select
                  value={version}
                  disabled={disabled}
                  onChange={(e) => {
                    setVersion(e.target.value === 'draft' ? 'draft' : 'source');
                    setOmitted(new Set());
                    setIndividual(false);
                  }}
                >
                  <option value="source">pc/MRP · {source.source_revision || 'no revision'}</option>
                  {source.draft && (
                    <option value="draft">{revisionName(source.draft.revision_label)}</option>
                  )}
                </select>
              </label>
              <p role="status">
                {source.parent_part_number} · {chosen.length} of {sourceLines.length} component
                lines
                {!!sourceLines.length && !chosen.length && ' · Select at least one line to copy.'}
              </p>
              {!!sourceLines.length && (
                <button
                  type="button"
                  disabled={disabled}
                  className="bom-link"
                  aria-expanded={individual}
                  onClick={() => setIndividual(!individual)}
                >
                  Choose individual lines
                </button>
              )}
              {individual && (
                <>
                  <div className="bom-copy-actions">
                    <button
                      type="button"
                      className="bom-link"
                      disabled={disabled || !omitted.size}
                      onClick={() => setOmitted(new Set())}
                    >
                      Select all lines
                    </button>
                    <button
                      type="button"
                      className="bom-link"
                      disabled={disabled || !chosen.length}
                      onClick={() => setOmitted(new Set(sourceLines.map((line) => line.line_id)))}
                    >
                      Clear selection
                    </button>
                  </div>
                  <div className="bom-batch-list">
                    {sourceLines.map((line, index) => (
                      <label key={line.line_id}>
                        <input
                          type="checkbox"
                          disabled={disabled}
                          checked={!omitted.has(line.line_id)}
                          onChange={() =>
                            setOmitted((prev) => {
                              const next = new Set(prev);
                              if (next.has(line.line_id)) next.delete(line.line_id);
                              else next.add(line.line_id);
                              return next;
                            })
                          }
                        />
                        {index + 1}. {line.part_number} · {line.quantity} {line.unit} ·{' '}
                        {line.reference}
                      </label>
                    ))}
                  </div>
                </>
              )}
              <DirectCopyPreview
                mode="lines"
                lines={sourceLines}
                target={parent}
                disabled={disabled}
                omitted={omitted}
                onOmit={(id) => {
                  setOmitted((prev) => new Set(prev).add(id));
                  setIndividual(true);
                }}
              />
              {!!chosen.length && (
                <div className="bom-copy-actions">
                  <button
                    type="button"
                    className="workspace-primary"
                    disabled={disabled}
                    onClick={() => apply(false)}
                  >
                    {count ? 'Append copied lines' : 'Copy lines to draft'}
                  </button>
                  {count > 0 && (
                    <button
                      type="button"
                      className="settings-button"
                      disabled={disabled}
                      onClick={() => apply(true)}
                    >
                      Replace {count} draft {count === 1 ? 'line' : 'lines'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <button type="button" className="bom-link" onClick={close}>
            Cancel copy
          </button>
        </div>
      )}
    </div>
  );
}
