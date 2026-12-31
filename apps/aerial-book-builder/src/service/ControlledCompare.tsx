import { useState } from 'react';
import { ChevronLeft, ChevronRight, Columns2, Eye } from 'lucide-react';
import { ControlledDialog } from './ControlledDialog';
import { PublicationStatus } from './ControlledFacts';
import { OriginalPreview } from './ControlledOutput';
import { useControlledLoad } from './useControlledTask';
import { ControlledProblem, verifyOutput, type ControlledClient } from './controlledClient';
import { reference } from './controlledModel';
import { approvalChanges, type LibraryDetail } from './controlledLibrary';

type CompareProps = {
  client: ControlledClient;
  detail: LibraryDetail;
  close: () => void;
  onChanged: () => void;
};
function OtherRevisions({
  client,
  detail,
  revision,
  choose,
  offset,
  page,
}: Pick<CompareProps, 'client' | 'detail'> & {
  revision: string;
  choose: (revision: string) => void;
  offset: number;
  page: (offset: number) => void;
}) {
  const { publication: p } = detail;
  const { data, error, retry } = useControlledLoad((signal) =>
    client.list({ view: 'history', code: p.code, offset }, signal),
  );
  if (error)
    return (
      <div role="alert">
        {error}{' '}
        <button type="button" className="workspace-button" onClick={retry}>
          Retry history
        </button>
      </div>
    );
  if (!data) return <p role="status">Reading revision labels…</p>;
  const items = data.items.filter((item) => item.publication.revision !== p.revision);
  return (
    <div className="cd-actions">
      <label>
        Compare rev {p.label} with
        <select
          value={items.some((item) => item.publication.revision === revision) ? revision : ''}
          onChange={(event) => choose(event.target.value)}
        >
          <option value="" disabled>
            Choose a revision
          </option>
          {items.map(({ publication: other }) => (
            <option key={other.revision} value={other.revision}>
              Rev {other.label} · {new Date(other.approved.at).toLocaleDateString()}
            </option>
          ))}
        </select>
      </label>
      {(offset > 0 || data.next_offset !== null) && (
        <>
          <button
            className="workspace-button"
            type="button"
            aria-label="Newer revisions"
            disabled={!offset}
            onClick={() => page(offset - 30)}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            className="workspace-button"
            type="button"
            aria-label="Older revisions"
            disabled={data.next_offset === null}
            onClick={() => page(data.next_offset!)}
          >
            <ChevronRight size={16} />
          </button>
        </>
      )}
    </div>
  );
}

export function VerifiedPreview({
  client,
  detail,
  onChanged,
}: Pick<CompareProps, 'client' | 'detail' | 'onChanged'>) {
  const { data, error, retry } = useControlledLoad(async (signal) => {
    const original = await client.original(detail, signal);
    await verifyOutput(client, detail, signal, onChanged);
    return original;
  });
  if (error)
    return (
      <div role="alert">
        {error}{' '}
        <button type="button" className="workspace-button" onClick={retry}>
          Retry preview
        </button>
      </div>
    );
  if (!data) return <p role="status">Checking the original…</p>;
  return (
    <OriginalPreview
      context={client.context}
      encoded={data.encoded}
      blob={data.blob}
      type={data.file.media_type}
      title={reference(detail.publication)}
    />
  );
}

function Comparison({ client, detail, revision, onChanged }: CompareProps & { revision: string }) {
  const [all, setAll] = useState(false);
  const [preview, setPreview] = useState(false);
  const { data, error, retry } = useControlledLoad(async (signal) => {
    const other = await client.read({ code: detail.publication.code, revision }, signal);
    const selected = await verifyOutput(client, detail, signal, onChanged);
    if (other.publication.latest_revision !== selected.publication.latest_revision)
      throw new ControlledProblem('The approval changed. Reopen the history to compare it.');
    return BigInt(revision) < BigInt(selected.publication.revision)
      ? [other, selected]
      : [selected, other];
  });
  if (error)
    return (
      <div role="alert">
        {error}{' '}
        <button type="button" className="workspace-button" onClick={retry}>
          Retry comparison
        </button>
      </div>
    );
  if (!data) return <p role="status">Checking both revisions…</p>;
  const [earlier, later] = data;
  const rows = approvalChanges(earlier, later);
  const changed = rows.filter((row) => row.changed);
  const file = earlier.definition.file;
  return (
    <>
      <div className="cd-comparison">
        {data.map((record) => (
          <div className="cd-stack" key={record.publication.revision}>
            <div>
              <div className="cd-heading">
                <h3>{reference(record.publication)}</h3>
                <PublicationStatus publication={record.publication} />
              </div>
              <p>{record.publication.title}</p>
              <strong className="cd-kicker">
                {record.publication.revision === detail.publication.revision
                  ? detail.link
                    ? 'Pinned to this work'
                    : 'Selected revision'
                  : record.publication.revision === record.publication.latest_revision
                    ? 'Latest revision'
                    : 'Compared revision'}
              </strong>
            </div>
            {preview && <VerifiedPreview client={client} detail={record} onChanged={onChanged} />}
          </div>
        ))}
      </div>
      {file && (
        <div className="cd-actions">
          <button
            type="button"
            className="workspace-button"
            aria-expanded={preview}
            onClick={() => setPreview(!preview)}
          >
            <Eye size={16} />
            {preview ? 'Hide originals' : 'Compare originals'}
          </button>
          <strong>
            {file.sha256 === later.definition.file?.sha256
              ? 'Same original file'
              : 'Different original files'}
          </strong>
          <span className="cd-muted">Checked by SHA-256</span>
        </div>
      )}
      <div className="cd-heading">
        <h3>
          {changed.length} {changed.length === 1 ? 'difference' : 'differences'}
        </h3>
        <label className="cd-check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          Also show unchanged details
        </label>
      </div>
      {!changed.length && !all ? (
        <p>No changes to the file, fields or approval details shown here.</p>
      ) : (
        <table className="cd-changes" aria-label="Revision differences">
          <thead>
            <tr>
              <th>Detail</th>
              <th>Rev {earlier.publication.label}</th>
              <th>Rev {later.publication.label}</th>
            </tr>
          </thead>
          <tbody>
            {(all ? rows : changed).map((row, index) => (
              <tr key={index} data-changed={row.changed}>
                <th>{row.name}</th>
                <td className="cd-preserve">{row.before || '—'}</td>
                <td className="cd-preserve">{row.after || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="cd-muted">Comparing leaves both revisions and all pinned work in place.</p>
    </>
  );
}

export function ControlledCompare(props: CompareProps) {
  const p = props.detail.publication;
  const [revision, choose] = useState(
    p.revision === p.latest_revision ? String(BigInt(p.revision) - 1n) : p.latest_revision,
  );
  const [offset, page] = useState(0);
  return (
    <ControlledDialog title={'Compare revisions · ' + p.code} close={props.close} wide>
      <div className="cd-actions">
        <Columns2 size={19} />
        <OtherRevisions
          {...props}
          key={offset}
          revision={revision}
          choose={choose}
          offset={offset}
          page={page}
        />
      </div>
      <Comparison {...props} key={revision} revision={revision} />
    </ControlledDialog>
  );
}
