export function RoutingComparison({ before, after }: { before: string[]; after: string[] }) {
  const changed = after.flatMap((value, index) =>
    value === before[index] ? [] : [{ number: index + 1, old: before[index], value }],
  );
  if (!changed.length) return <p>No pc/MRP BOM comment changes.</p>;
  return (
    <table aria-label="pc/MRP BOM comment changes">
      <thead>
        <tr>
          <th>Comment</th>
          <th>Before</th>
          <th>After</th>
        </tr>
      </thead>
      <tbody>
        {changed.map((row) => (
          <tr key={row.number}>
            <th scope="row">{row.number}</th>
            <td style={{ whiteSpace: 'pre-wrap' }}>{row.old || 'Empty'}</td>
            <td style={{ whiteSpace: 'pre-wrap' }}>{row.value || 'Empty'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ApprovedRouting({ slots, verified }: { slots: string[]; verified: boolean }) {
  return (
    <details>
      <summary>{verified ? 'Verified' : 'Approved'} pc/MRP BOM comments</summary>
      {verified && <p>The source refresh matched all 20 comment positions.</p>}
      <table aria-label="Approved pc/MRP BOM comment positions">
        <thead>
          <tr>
            <th>Comment</th>
            <th>Approved text</th>
          </tr>
        </thead>
        <tbody>
          {slots.map((value, index) => (
            <tr key={index}>
              <th scope="row">{index + 1}</th>
              <td style={{ whiteSpace: 'pre-wrap' }}>{value || 'Empty'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
