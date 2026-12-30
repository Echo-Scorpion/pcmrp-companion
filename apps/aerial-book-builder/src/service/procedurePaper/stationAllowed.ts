import type { ProcedureResponse } from '../generated/types.gen';

export function stationAllowed({
  selected,
  current,
  content,
  reader_print,
  held,
  links_changed,
}: ProcedureResponse) {
  // ProcedureResponse omits reader_print when allowed, including on older service versions.
  return (
    reader_print !== false &&
    selected.status === 'approved' &&
    current?.status === 'approved' &&
    selected.revision === current.revision &&
    selected.procedure_id === current.procedure_id &&
    selected.procedure_id === content.procedure_id &&
    !held &&
    !links_changed?.length
  );
}
