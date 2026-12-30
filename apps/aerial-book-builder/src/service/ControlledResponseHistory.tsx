import { useState } from 'react';
import { ControlledDialog } from './ControlledDialog';
import { ControlledProblem, verifyOutput, type ControlledClient } from './controlledClient';
import { actorText, reference, responseStatus, scopeText } from './controlledModel';
import { useControlledLoad } from './useControlledTask';
import type { ControlledDetail, ControlledEntry } from './generated/types.gen';

type Props = {
  detail: ControlledDetail;
  client: ControlledClient;
  close: () => void;
  onChanged?: () => void;
};

function value(entry: ControlledEntry, key: string) {
  const answer = entry.answers.find((answer) => answer.key === key);
  // A literal dash is a valid text answer. Compare absence before formatting.
  if (!answer) return undefined;
  const result = answer.value === true ? 'Signed' : answer.value;
  return result + (entry.exceptions.includes(key) ? ' · Exception' : '');
}

function Pair({ detail, client, onChanged, version }: Props & { version: string }) {
  const { link, entry, definition } = detail;
  const [changesOnly, setChangesOnly] = useState(false);
  const { data, error, retry } = useControlledLoad(async (signal) => {
    const other = await client.read({ link_id: link!.link_id, version }, signal);
    await verifyOutput(client, detail, signal, () => onChanged?.());
    if (
      !other.entry ||
      other.link?.version !== link!.version ||
      other.publication.code !== detail.publication.code ||
      other.publication.revision !== detail.publication.revision
    )
      throw new ControlledProblem('The response changed. Open the latest evidence and try again.');
    return other.entry;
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
  if (!data) return <p role="status">Checking saved responses…</p>;
  const [first, second] =
    BigInt(data.version) < BigInt(entry!.version) ? [data, entry!] : [entry!, data];
  const checks = definition.fields.map((field) => [
    [field.label, field.unit].filter(Boolean).join(' · '),
    value(first, field.key),
    value(second, field.key),
  ]);
  const differences = checks.filter(([, before, after]) => before !== after).length;
  const rows = [
    ...checks,
    ['Notes', first.note, second.note],
    ['Reason for correction', first.reason, second.reason],
    ['Recorded by', actorText(first.recorded), actorText(second.recorded)],
  ];
  return (
    <>
      <div className="cd-heading">
        <strong role="status">
          {differences} of {checks.length} {checks.length === 1 ? 'answer' : 'answers'} changed
        </strong>
        {checks.length > 1 && (
          <label className="cd-check">
            <input
              type="checkbox"
              checked={changesOnly}
              onChange={(event) => setChangesOnly(event.target.checked)}
            />
            Show changed answers only
          </label>
        )}
      </div>
      <table className="cd-changes" aria-label="Saved answers">
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">{responseStatus(first, link!).heading}</th>
            <th scope="col">{responseStatus(second, link!).heading}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([field, before, after], index) =>
            changesOnly && index < checks.length && before === after ? null : (
              <tr key={index} data-changed={before !== after}>
                <th scope="row">
                  {field}
                  {before !== after && <small> · Changed</small>}
                </th>
                <td className="cd-preserve">
                  {before ?? <em>No answer</em>}
                  {before === '' && <em>None</em>}
                </td>
                <td className="cd-preserve">
                  {after ?? <em>No answer</em>}
                  {after === '' && <em>None</em>}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </>
  );
}

export function ResponseComparison(props: Props) {
  const { entry, link, publication } = props.detail;
  const latest = link!.version;
  const [version, setVersion] = useState(
    entry!.version === latest ? String(BigInt(latest) - 1n) : latest,
  );
  return (
    <ControlledDialog title="Compare saved responses" close={props.close} wide>
      <h3>
        {reference(publication)} · {publication.title}
      </h3>
      <p>{scopeText(link!.scope)}</p>
      <p>
        Only saved answers appear here. Latest response {latest}
        {link!.exceptions.length ? ' · Exception' : ''}.
      </p>
      <div className="cd-actions">
        <strong>
          Compare response {entry!.version} with {version}
        </strong>
        <button
          type="button"
          className="workspace-button"
          disabled={version === '1' || (version === '2' && entry!.version === '1')}
          onClick={() =>
            setVersion(
              String(BigInt(version) - (BigInt(version) - 1n === BigInt(entry!.version) ? 2n : 1n)),
            )
          }
        >
          Previous version
        </button>
        <button
          type="button"
          className="workspace-button"
          disabled={
            version === latest ||
            (BigInt(version) + 1n === BigInt(latest) && entry!.version === latest)
          }
          onClick={() =>
            setVersion(
              String(BigInt(version) + (BigInt(version) + 1n === BigInt(entry!.version) ? 2n : 1n)),
            )
          }
        >
          Next version
        </button>
      </div>
      <Pair {...props} key={version} version={version} />
    </ControlledDialog>
  );
}
