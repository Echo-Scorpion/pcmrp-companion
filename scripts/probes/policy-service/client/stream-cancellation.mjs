import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Pinned generator 0.99.0 catches synchronous cancellation errors only. A
// reader that has already errored returns a rejected cancellation promise:
// https://streams.spec.whatwg.org/#generic-reader-cancel
// Keep this exact adjustment in generation and isolated drift checks alike.
export async function observeStreamCancellation(output) {
  const path = join(output, 'core/serverSentEvents.gen.ts');
  const source = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
  const before = `        const abortHandler = () => {
          try {
            reader.cancel();
          } catch {
            // noop
          }
        };`;
  if (source.split(before).length !== 2) {
    throw new Error('Generated stream cancellation changed; review the pinned generator output');
  }
  await writeFile(
    path,
    source.replace(
      before,
      before.replace('reader.cancel();', 'void reader.cancel().catch(() => {});'),
    ),
  );
}
