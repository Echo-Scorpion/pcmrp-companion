import {
  commentText,
  officialSlots,
  type NativeCommentSource,
  type RoutingEdit,
} from './nativeBomComments';

function ReadComments({ slots }: { slots: string[] }) {
  return <p className="bom-comment-text">{commentText(slots) || 'No BOM comments.'}</p>;
}

export function NativeBomComments({
  source,
  edit,
  editable,
  text,
  error,
  onChange,
  onDiscard,
}: {
  source?: NativeCommentSource | null;
  edit: RoutingEdit | null;
  editable: boolean;
  text?: string;
  error?: string;
  onChange: (text: string) => void;
  onDiscard: () => void;
}) {
  const current = officialSlots(source);
  const slots = edit?.slots ?? current;
  const conflict = !!edit && source?.fingerprint !== edit.expected_fingerprint;
  return (
    <section className="bom-native-comments" aria-label="pc/MRP BOM comments">
      {!current && (
        <p role="status">
          {source?.state === 'ambiguous'
            ? 'pc/MRP has multiple BOM Comments records for this part. Resolve the duplicates in pc/MRP and refresh the source to edit them here.'
            : 'The current snapshot has no readable pc/MRP BOM comments. Refresh the source to load them.'}
        </p>
      )}
      {source?.state === 'ambiguous' &&
        source.records.map((record, i) => (
          <div key={i}>
            <strong>pc/MRP record {i + 1}</strong>
            <ReadComments slots={record} />
          </div>
        ))}
      {conflict && (
        <>
          <p role="status">
            The saved comments are based on an earlier revision. Compare them in Revision history.
          </p>
          {current && (
            <>
              <strong>Current pc/MRP comments</strong>
              <ReadComments slots={current} />
            </>
          )}
          <strong>Proposed comments</strong>
        </>
      )}
      {slots &&
        (editable && current && !conflict ? (
          <label>
            pc/MRP BOM comments
            <textarea
              rows={6}
              value={text ?? commentText(slots)}
              aria-invalid={!!error}
              aria-label="pc/MRP BOM comments"
              aria-describedby="bom-comment-hint"
              onChange={(e) => onChange(e.target.value)}
            />
            <small id="bom-comment-hint">
              Type or paste assembly instructions. Long lines wrap to fit pc/MRP.
            </small>
          </label>
        ) : (
          <ReadComments slots={slots} />
        ))}
      {error && <p role="alert">{error}</p>}
      {(edit || text !== undefined) && editable && (
        <button className="settings-button" type="button" onClick={onDiscard}>
          Discard proposed native comments
        </button>
      )}
    </section>
  );
}
