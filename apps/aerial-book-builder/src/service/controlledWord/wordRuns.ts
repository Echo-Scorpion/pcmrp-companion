/** A Word run owns its formatting. Leave surviving letters in their original runs. */
export function editRuns(runs: string[], value: string): string[] {
  if (!runs.length) return [value];
  const before = Array.from(runs.join(''));
  const after = Array.from(value);
  let left = 0;
  while (left < before.length && before[left] === after[left]) ++left;
  let right = 0;
  while (
    right < Math.min(before.length, after.length) - left &&
    before[before.length - 1 - right] === after[after.length - 1 - right]
  )
    ++right;
  const end = before.length - right;
  const inserted = after.slice(left, after.length - right);
  let at = 0;
  let written = false;
  return runs.map((run, index) => {
    const letters = Array.from(run);
    const start = at;
    at += letters.length;
    const output = letters.slice(0, Math.max(0, left - start));
    // For insertions at a boundary prefer the following run. An append uses
    // the final populated run, even if Word left empty runs after it.
    if (
      !written &&
      (at > left || (at === before.length && (run || !at || index === runs.length - 1)))
    ) {
      output.push(...inserted);
      written = true;
    }
    output.push(...letters.slice(Math.max(0, end - start)));
    return output.join('');
  });
}

export function legalLine(text: string): boolean {
  return (
    Array.from(text).length <= 4096 &&
    !/[^\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(text)
  );
}
