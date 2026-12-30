import { copyTree } from './assemblyCopy';
import { readBomWorkspace } from './engineeringWorkspaceClient';

export type CopyAuthority = Parameters<typeof readBomWorkspace>[0];

export async function readReplacementTree(
  authority: CopyAuthority,
  number: string,
  fingerprint: string,
  signal: AbortSignal,
) {
  const source = await readBomWorkspace(
    authority,
    { action: 'copy_source', source_part_number: number },
    signal,
  );
  if (source.assemblies[0]?.part_number !== number)
    throw new Error('The replacement BOM does not match the selected assembly.');
  const tree = copyTree(source);
  // The candidate fingerprint covers both the part master and its nested BOM.
  // It is different from the source fingerprint returned by copy_source.
  const selection = await readBomWorkspace(
    authority,
    { action: 'part_detail', part_number: number, for_copy: true },
    signal,
  );
  if (
    !selection.current ||
    !selection.has_bom ||
    selection.part_number !== number ||
    selection.source_fingerprint !== fingerprint
  )
    throw new Error('Recheck the selected assembly and its components.');
  return tree;
}
