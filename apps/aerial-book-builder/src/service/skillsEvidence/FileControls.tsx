import { DocumentInput } from '../controlledMedia/DocumentInput';
import { useUiText } from '../interfaceLanguage';
import { lazy, Suspense, useState } from 'react';
import { Download, Eye } from 'lucide-react';
import type { CertificateFile, LeanPhoto, TrainingEvent } from '../generated/types.gen';
import { leanDateTime } from '../leanValues';
import type { LeanOwner } from '../leanClient';
import { LeanImage, LeanProblem } from '../LeanShared';
import { useLeanTask } from '../leanHooks';
import {
  download,
  downloadCertificate,
  inspectCertificate,
  readPortrait,
  type EvidenceLink,
  type Selection,
} from './certificate';

const OriginalPreview = lazy(async () => ({
  default: (await import('../ControlledOutput')).OriginalPreview,
}));
const ready = () => {};
function description(file: CertificateFile) {
  return (
    file.media_type.split('/')[1].toUpperCase() + ' · ' + Math.ceil(file.byte_length / 1024) + ' KB'
  );
}

export function CertificateInput({
  selected,
  change,
  reading,
}: {
  selected?: Selection;
  change: (selection?: Selection) => void;
  reading: (busy: boolean) => void;
}) {
  const t = useUiText();
  const task = useLeanTask();
  return (
    <div className="lean-stack tight">
      <DocumentInput
        label={t('Attach external certificate')}
        accept="application/pdf,image/png,image/jpeg"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          change();
          reading(true);
          void task.run(() => inspectCertificate(file), change).finally(() => reading(false));
        }}
      />
      <small>
        {t(
          'Use a PDF without forms, links or passwords, or a PNG or JPEG up to 8 MB. Recording the assessment verifies the file and keeps the original with this record.',
        )}
      </small>
      {task.busy && <span role="status">{t('Checking file…')}</span>}
      {selected && (
        <div className="lean-actions">
          <strong>
            {selected.original instanceof File ? selected.original.name : t('Certificate')} ·{' '}
            {description(selected.file)}
          </strong>
          <button type="button" onClick={() => change()}>
            {t('Remove certificate')}
          </button>
        </div>
      )}
      <LeanProblem message={task.error} />
    </div>
  );
}

export function Portrait({
  owner,
  employee,
  version,
  name,
}: {
  owner: LeanOwner;
  employee: string;
  version: string;
  name: string;
}) {
  const t = useUiText();
  const [photo, show] = useState<LeanPhoto>();
  const task = useLeanTask();
  if (!owner.supervise || !owner.valid()) return null;
  return (
    <div className="sm-portrait">
      <button
        type="button"
        disabled={task.busy}
        aria-expanded={!!photo}
        aria-label={
          (photo ? t('Hide photo of') + ' ' : t('View photo of') + ' ') + name + ' · ' + employee
        }
        onClick={() =>
          photo
            ? show(undefined)
            : void task.run((signal) => readPortrait(owner, employee, version, signal), show)
        }
      >
        {photo ? t('Hide photo') : task.busy ? t('Loading…') : t('View photo')}
      </button>
      {photo && <LeanImage photo={photo} />}
      <LeanProblem message={task.error} />
    </div>
  );
}

export function RecordCertificate({
  owner,
  link,
  file,
  addendum,
  compact,
}: {
  owner: LeanOwner;
  link: EvidenceLink;
  file?: CertificateFile | null;
  addendum?: TrainingEvent['certificate_addendum'];
  compact?: boolean;
}) {
  const t = useUiText();
  if (!owner.supervise || !owner.valid()) return null;
  if (file) return <Certificate owner={owner} link={link} compact={compact} file={file} />;
  if (!addendum) return null;
  return (
    <>
      <small>
        {t('Uploaded by')} {addendum.uploaded_by_name ?? addendum.uploaded_by} ·{' '}
        {leanDateTime(addendum.uploaded_at)}
      </small>
      <Certificate owner={owner} link={link} compact={compact} file={addendum.file} />
    </>
  );
}

export function Certificate({
  owner,
  link,
  file,
  compact = false,
}: {
  owner: LeanOwner;
  link: EvidenceLink;
  file: CertificateFile;
  compact?: boolean;
}) {
  const t = useUiText();
  const [preview, show] = useState('');
  const [status, report] = useState('');
  const task = useLeanTask();
  if (!owner.supervise || !owner.valid()) return null;
  function request(save: boolean) {
    report('');
    show('');
    void task.run(async (signal) => {
      const blob = await downloadCertificate(owner, link, file, signal);
      if (save) {
        const ext =
          blob.type === 'application/pdf' ? 'pdf' : blob.type === 'image/png' ? 'png' : 'jpg';
        download(blob, 'Training_certificate_' + link.skill_id + '_V' + link.version + '.' + ext);
        report(t('Download requested. Keep the copy in a private location.'));
      } else {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let data = '';
        for (let i = 0; i < bytes.length; i += 16384)
          data += String.fromCharCode(...bytes.subarray(i, i + 16384));
        signal.throwIfAborted();
        if (owner.valid() && owner.supervise) show(btoa(data));
      }
    });
  }
  return (
    <div className="lean-stack tight">
      <small>
        {t('Certificate ·')} {description(file)} · V{link.version}
      </small>
      <div className="lean-actions">
        {!compact && (
          <button
            type="button"
            disabled={task.busy}
            aria-expanded={!!preview}
            onClick={() => (preview ? show('') : request(false))}
          >
            <Eye size={15} />
            {preview ? t('Close certificate') : t('View certificate')}
          </button>
        )}
        <button type="button" disabled={task.busy} onClick={() => request(true)}>
          <Download size={15} />
          {t('Download certificate')}
        </button>
      </div>
      {task.busy && <small role="status">{t('Checking the original…')}</small>}
      {status && <small role="status">{status}</small>}
      {preview && (
        <Suspense fallback={<p role="status">{t('Opening certificate…')}</p>}>
          <OriginalPreview
            type={file.media_type}
            title={t('Training certificate')}
            encoded={preview}
            onPageRendered={ready}
          />
        </Suspense>
      )}
      <LeanProblem message={task.error} />
    </div>
  );
}
