import { UiFailure } from '../interfaceLanguage/issue';
import { sidecarCall } from '../../hooks/useSidecar';
import { record } from '../../lib/remoteProtocol';
import type { ServiceContext } from '../generated/types.gen';

const limit = 8 * 1024 * 1024;
const invalid = 'Cannot show this Word file in full. Check the DOCX or provide a flat PDF.';

export async function manualText(context: ServiceContext, data: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  if (
    !data.startsWith('UEsDB') ||
    data.length % 4 ||
    (data.length / 4) * 3 - padding > limit ||
    /[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding))
  )
    throw new UiFailure(invalid);
  let response: unknown;
  try {
    response = await sidecarCall('service.procedure.manual-text', {
      expected_context: context,
      data,
    });
  } catch (reason) {
    signal.throwIfAborted();
    const code = reason instanceof Error ? reason.message : String(reason);
    if (code === 'library-denied') throw new UiFailure('Reopen Documents to check your access.');
    throw new UiFailure(invalid);
  }
  signal.throwIfAborted();
  if (
    !record(response) ||
    !Array.isArray(response.paragraphs) ||
    response.paragraphs.length > 300 ||
    !response.paragraphs.every(
      (line): line is string => typeof line === 'string' && Array.from(line).length <= 4096,
    ) ||
    !response.paragraphs.some((line) => line.trim())
  )
    throw new UiFailure(invalid);
  return response.paragraphs;
}
