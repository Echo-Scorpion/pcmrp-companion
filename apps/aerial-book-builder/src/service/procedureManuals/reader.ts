import type { Original } from '../controlledClient';
import { sameControlledFile } from '../controlledModel';
import type { ControlledDetail, ProcedureResponse } from '../generated/types.gen';
import {
  approvedManual,
  changedManual,
  checkOriginal,
  sameManual,
  type ManualReference,
} from './manual';

type Reader = {
  valid: () => boolean;
  procedure: () => Promise<ProcedureResponse>;
  document: () => Promise<ControlledDetail>;
  original: (detail: ControlledDetail) => Promise<Original>;
};

export async function readManual(source: ManualReference, api: Reader, signal: AbortSignal) {
  function live() {
    signal.throwIfAborted();
    if (!api.valid()) throw Error(changedManual);
  }
  async function authorized() {
    live();
    const result = await api.procedure();
    live();
    if (!sameManual(approvedManual(result), source)) throw Error(changedManual);
    const detail = await api.document();
    live();
    checkOriginal(source, detail);
    return detail;
  }
  const detail = await authorized();
  const original = await api.original(detail);
  if (!sameControlledFile(detail.definition.file, original.file)) throw Error(changedManual);
  const after = await authorized();
  if (
    !sameControlledFile(after.definition.file, original.file) ||
    detail.definition.pages !== after.definition.pages
  )
    throw Error(changedManual);
  return original;
}
