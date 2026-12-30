import { ControlledProblem, prepareIntake, type Intake } from '../controlledClient';
import { sameControlledFile, unsafeDocumentText } from '../controlledModel';
import {
  LibraryError,
  type LibraryClient,
  type LibraryScope,
  type LibraryItem,
  type LibraryPreview,
} from '../linkedLibrary';

export type CopyIdentity = { name: string; file: Intake['file'] };

const changed = 'The linked original changed. Refresh the folder and choose it again.';

async function original(item: LibraryItem, preview: LibraryPreview) {
  if (!('data' in preview) || item.folder || !item.version) throw new ControlledProblem(changed);
  const extension = item.name.split('.').at(-1)?.toLowerCase();
  if (!item.name.includes('.') || (extension === 'jpg' ? 'jpeg' : extension) !== preview.kind)
    throw new ControlledProblem(changed);
  if (
    Array.from(item.name).length > 120 ||
    item.name !== item.name.trim() ||
    /[/\u202a-\u202e\u2066-\u2069]/u.test(item.name) ||
    unsafeDocumentText(item.name)
  )
    throw new ControlledProblem(
      'Use a plain filename up to 120 characters without paths or credentials.',
    );
  if (!item.bytes || item.bytes > 8 * 1024 * 1024)
    throw new ControlledProblem(
      'Choose a nonempty file no larger than 8 MiB for controlled documents.',
    );
  if (preview.data.length !== Math.ceil(item.bytes / 3) * 4) throw new ControlledProblem(changed);
  const type = preview.kind === 'pdf' ? 'application/pdf' : 'image/' + preview.kind;
  const raw = atob(preview.data);
  if (raw.length !== item.bytes) throw new ControlledProblem(changed);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return prepareIntake(new File([bytes], item.name, { type }));
}

export async function identifyCopy(
  item: LibraryItem,
  preview: LibraryPreview,
): Promise<CopyIdentity> {
  const { file } = await original(item, preview);
  return { name: item.name, file };
}

export type LinkedCopy = CopyIdentity & { read: (signal: AbortSignal) => Promise<Intake> };
export type CheckAccess = (refresh: boolean) => Promise<boolean>;

const denied = () =>
  new ControlledProblem('Documents access changed. Recheck your sign-in.', 'library-denied');

// Bind the selected revision, not a search result index or a full Windows path.
// No file content survives between steps. The native preview validates the
// linked folder and file version before and after each bounded read.
export function bindCopy(
  selected: CopyIdentity,
  folder: LibraryScope,
  entry: LibraryItem,
  preview: LibraryClient['preview'],
  allowed: CheckAccess,
): LinkedCopy {
  // Listing objects can be replaced or edited while the confirmation is
  // open. Keep the approved choice separate from the caller's display data.
  const [identity, scope, item] = structuredClone([selected, folder, entry] as const);
  return {
    name: identity.name,
    file: { ...identity.file },
    async read(signal) {
      signal.throwIfAborted();
      if (item.name !== identity.name) throw new ControlledProblem(changed);
      if (!(await allowed(false))) throw denied();
      signal.throwIfAborted();
      const data = await preview(scope, item).catch(async (problem) => {
        signal.throwIfAborted();
        if (problem instanceof LibraryError && problem.code === 'library-denied') {
          await allowed(true);
          throw denied();
        }
        throw new ControlledProblem(
          problem instanceof LibraryError
            ? problem.message
            : 'Could not verify the linked file. Try again.',
        );
      });
      signal.throwIfAborted();
      const candidate = await original(item, data);
      signal.throwIfAborted();
      if (!sameControlledFile(identity.file, candidate.file))
        throw new ControlledProblem(changed);
      if (!(await allowed(true))) throw denied();
      signal.throwIfAborted();
      return candidate;
    },
  };
}
