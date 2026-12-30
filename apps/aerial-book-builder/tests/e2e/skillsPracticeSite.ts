import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// The browser gets a locally built handheld bundle and its actual content security policy.
// Match only the root document and top-level build assets, with no arbitrary filesystem paths.
export async function practiceSite(
  folder: 'training-web' | 'posted-web' | 'capture-web' | 'guide-capture-web',
) {
  const root = resolve(process.cwd(), folder === 'guide-capture-web' ? 'tmp' : '../../tmp', folder);
  const config = await readFile(resolve(root, 'web.config'), 'utf8');
  const policy = config.match(/Content-Security-Policy" value="([^"]+)"/)?.[1];
  if (!policy) throw Error('Missing content security policy in ' + folder);
  const referrer = config.match(/Referrer-Policy" value="([^"]+)"/)?.[1];
  if (referrer !== (folder === 'posted-web' ? 'no-referrer' : 'same-origin'))
    throw Error('Unexpected referrer policy in ' + folder);
  const headers = {
    'Content-Security-Policy': policy,
    'Referrer-Policy': referrer,
    'Cache-Control': 'no-store',
  };
  return (part: string) => {
    if (part && !/^assets\/[a-zA-Z0-9_.-]+\.(?:css|js|mjs)$/.test(part)) return null;
    return {
      path: resolve(root, part || 'index.html'),
      headers,
      ...(part.endsWith('.mjs') ? { contentType: 'text/javascript' } : {}),
    };
  };
}
