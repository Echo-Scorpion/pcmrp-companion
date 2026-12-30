import { UiFailure } from './interfaceLanguage/issue';
import { sidecarCall } from '../hooks/useSidecar';
import { record } from '../lib/remoteProtocol';
import type { ServiceContext } from './generated/types.gen';

const maxBytes = 16 * 1024 * 1024;

// Only the bytes the author selected reach the local Office reader. Passing a
// filename or a filesystem path here would create a second way to read disk.
async function encode(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!/\.docx$/i.test(file.name))
    throw new UiFailure('Choose a DOCX file. Save an older Word file as DOCX first.');
  if (!file.size || file.size > maxBytes)
    throw new UiFailure('Choose a nonempty Word document up to 16 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  if (bytes.byteLength !== file.size) throw new UiFailure('This file changed. Select it again.');
  const pieces: string[] = [];
  for (let start = 0; start < bytes.length; start += 24576) {
    pieces.push(btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))));
  }
  return pieces.join('');
}

export const procedureWord =
  (context: ServiceContext) =>
  async (file: File, signal: AbortSignal): Promise<string[]> => {
    const data = await encode(file, signal);
    signal.throwIfAborted();
    let result: unknown;
    const invalid = 'Could not read this Word document. Save it as DOCX or import a PDF instead.';
    try {
      result = await sidecarCall('service.procedure.read-word', {
        expected_context: context,
        data,
      });
    } catch (error) {
      signal.throwIfAborted();
      const code = error instanceof Error ? error.message : String(error);
      if (code === 'library-denied')
        throw new UiFailure('Check your access to Procedures before importing the file.');
      if (code === 'procedure-length')
        throw new UiFailure('Split this document into smaller files to import every step.');
      if (code === 'Native service capacity occupied')
        throw new UiFailure('Another file is opening. Try again in a moment.');
      throw new Error(invalid);
    }
    signal.throwIfAborted();
    if (
      !record(result) ||
      !Array.isArray(result.paragraphs) ||
      result.paragraphs.length > 300 ||
      !result.paragraphs.every((value) => typeof value === 'string' && value.length <= 262144)
    )
      throw new Error(invalid);
    return result.paragraphs;
  };
