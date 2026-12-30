import type { SpoolEvidence } from './reportPrintProtocol';

export function spoolMessage(value: SpoolEvidence | null) {
  if (!value) return 'The Windows queue has not been observed.';
  if (value.state === 'missing')
    return 'This item is no longer in the Windows queue. Its output cannot be inferred.';
  if (value.state === 'identity_mismatch')
    return 'The printer or job identity changed. It has not been adopted.';
  if (value.state === 'unavailable') return 'The Windows queue could not be checked.';
  const bits = value.status_bits ?? 0;
  if (bits & 0x40) return 'Windows reports that paper is needed.';
  if (bits & 0x20) return 'Windows reports that the printer is offline.';
  if (bits & 0x2) return 'Windows reports a printer error.';
  if (bits & 0x1) return 'Windows reports that this job is paused.';
  if (bits & (0x80 | 0x1000)) return 'Windows reports completion; check the physical output.';
  if (bits & 0x10)
    return 'Windows reports that the job is printing; physical output is unconfirmed.';
  return 'A matching job is in the Windows queue; physical output is unconfirmed.';
}
