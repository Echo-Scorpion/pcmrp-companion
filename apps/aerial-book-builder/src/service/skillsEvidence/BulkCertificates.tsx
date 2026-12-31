import { DocumentInput } from '../controlledMedia/DocumentInput';
import { useRef, useState } from 'react';
import { CheckCircle2, FileUp } from 'lucide-react';
import type { LeanOwner } from '../leanClient';
import { useLeanDraft } from '../leanDrafts';
import { useLeanTask } from '../leanHooks';
import { LeanHeading, LeanProblem } from '../LeanShared';
import { useUiText, type UiKey } from '../interfaceLanguage';
import { Certificate } from './FileControls';
import { CertificatePicker, LocalCertificate } from './CertificateReview';
import {
  actionable,
  batchStatus,
  chooseRecord,
  commitBatch,
  inspectPdf,
  type CertificateRow,
  type RowStatus,
} from './batch';
import './certificates.css';

const statusText: Record<RowStatus, UiKey> = {
  invalid: 'Invalid PDF',
  duplicate: 'Duplicate PDF',
  collision: 'Same assessment twice',
  unmatched: 'No match',
  unassessed: 'No assessment recorded',
  unavailable: 'Unavailable',
  occupied: 'Certificate already on file',
  changed: 'Assessment changed',
  ready: 'Ready',
  attached: 'Attached',
  retry: 'Check the file and retry',
};
const chooseHint =
  'Use up to 50 PDFs, 8 MB each. A name like E-18__GAUGE.pdf suggests an employee and skill.';
const maxFiles = 50;

export default function BulkCertificates({ owner, back }: { owner: LeanOwner; back: () => void }) {
  const t = useUiText();
  const [rows, setRows, discard, , restore] = useLeanDraft<CertificateRow[]>(
    ['certificate-batch'],
    [],
  );
  const [selection, choose] = useState<{ id: string; mode: 'assign' | 'preview' }>();
  const picker = useRef<HTMLInputElement>(null);
  const [tooMany, excess] = useState(false);
  const task = useLeanTask();
  const [progress, report] = useState('');
  if (!owner.supervise || !owner.valid()) return null;
  const finished = rows.filter((row) => row.state === 'attached').length;
  const awaiting = actionable(rows).length;
  function update(next: CertificateRow) {
    setRows((previous) => previous.map((row) => (next.id === row.id ? next : row)));
  }
  function clear() {
    discard();
    setRows([]);
    excess(false);
    choose(undefined);
    task.clearError();
  }
  function inspect(files: File[]) {
    if (!files.length) return;
    if (rows.length + files.length > maxFiles) {
      excess(true);
      return;
    }
    excess(false);
    choose(undefined);
    void task.run(async (signal) => {
      for (const [i, file] of files.entries()) {
        report(i + 1 + ' / ' + files.length + ' · ' + file.name);
        const next = await inspectPdf(owner, file, signal);
        signal.throwIfAborted();
        setRows((previous) => [...previous, next]);
      }
    });
  }
  function submit() {
    choose(undefined);
    let latest = rows;
    void task.run((signal) =>
      commitBatch(
        owner,
        rows,
        signal,
        (row) => {
          latest = latest.map((prev) => (prev.id === row.id ? row : prev));
          // A lost receipt can temporarily replace this panel with the common
          // verification screen. Preserve the reviewed mapping before the write.
          restore(latest);
          setRows(latest);
        },
        report,
        t,
      ),
    );
  }
  return (
    <>
      <LeanHeading title={t('Upload certificates')} back={task.busy ? undefined : back}>
        <DocumentInput
          ref={picker}
          hidden
          aria-label={t('Choose PDFs')}
          multiple
          accept=".pdf,application/pdf"
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            inspect(files);
          }}
          disabled={task.busy || rows.length >= maxFiles}
        />
        <button
          type="button"
          disabled={task.busy || rows.length >= maxFiles}
          onClick={() => picker.current?.click()}
        >
          <FileUp size={16} aria-hidden />
          {t('Choose PDFs')}
        </button>
        {!!rows.length && (
          <button type="button" disabled={task.busy} onClick={clear}>
            {t('Clear')}
          </button>
        )}
        <button
          type="button"
          className="lean-primary"
          disabled={task.busy || !awaiting}
          onClick={submit}
        >
          {t('Attach reviewed PDFs')} · {awaiting}
        </button>
      </LeanHeading>
      <div className="lean-body lean-stack certificate-batch">
        <div className="lean-note">
          <p>
            {t(
              'Check each PDF against the latest assessment. Attaching it keeps the grade and signatures unchanged.',
            )}
          </p>
          <small>
            {t(chooseHint)} {t('Up to 64 MB per supervisor in 24 hours.')}
          </small>
        </div>
        <LeanProblem message={tooMany ? t(chooseHint) : task.error} />
        <div role="status" className="certificate-progress">
          {task.busy
            ? progress
            : rows.length
              ? t('Attached') + ' · ' + finished + ' / ' + rows.length
              : null}
        </div>
        {rows.map((row) => {
          const status = batchStatus(rows, row);
          const assigned = selection?.id === row.id && selection.mode === 'assign';
          const preview = selection?.id === row.id && selection.mode === 'preview';
          const complete = status === 'attached';
          const match = row.match;
          const check = status === 'ready' || status === 'retry';
          return (
            <article key={row.id} aria-label={row.name} className="lean-panel lean-stack tight">
              <div className="certificate-summary">
                <div>
                  <strong>
                    <bdi>{row.name}</bdi>
                  </strong>
                  <small className={complete ? 'lean-good' : check ? '' : 'lean-alert'}>
                    {complete && <CheckCircle2 aria-hidden size={15} />} {t(statusText[status])}
                  </small>
                </div>
                <div>
                  {match && (
                    <>
                      <strong>
                        {match.employee} · {match.employee_id}
                      </strong>
                      <small>
                        {match.skill} · {match.skill_id}
                      </small>
                    </>
                  )}
                </div>
                <div>
                  {match && (
                    <>
                      <span>
                        {t('Assessment')} · {match.assessed_on} · V{match.assessment_version}
                      </span>
                      <small>
                        {t('Assessed level')} {match.level}
                        {match.trainer ? ' · ' + match.trainer : ''}
                        {match.expires_on ? ' · ' + t('Expires') + ' ' + match.expires_on : ''}
                      </small>
                    </>
                  )}
                </div>
                {check && (
                  <label className="lean-check">
                    <input
                      type="checkbox"
                      checked={row.checked}
                      disabled={task.busy}
                      onChange={(e) => update({ ...row, checked: e.currentTarget.checked })}
                    />
                    {t('Reviewed')}
                  </label>
                )}
              </div>
              {complete && row.selected && match ? (
                <Certificate
                  owner={owner}
                  file={row.selected.file}
                  link={{
                    employee_id: match.employee_id,
                    skill_id: match.skill_id,
                    version: match.assessment_version,
                  }}
                />
              ) : (
                <div className="lean-actions">
                  {row.selected && status !== 'duplicate' && (
                    <>
                      <button
                        type="button"
                        disabled={task.busy}
                        aria-expanded={assigned}
                        onClick={() =>
                          choose(assigned ? undefined : { id: row.id, mode: 'assign' })
                        }
                      >
                        {assigned ? t('Cancel') : t('Choose a training record')}
                      </button>
                      <button
                        type="button"
                        disabled={task.busy}
                        aria-expanded={preview}
                        onClick={() =>
                          choose(preview ? undefined : { id: row.id, mode: 'preview' })
                        }
                      >
                        {preview ? t('Close') : t('Review PDF')}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={task.busy}
                    onClick={() => {
                      setRows(rows.filter((other) => row.id !== other.id));
                      excess(false);
                      if (assigned || preview) choose(undefined);
                    }}
                  >
                    {t('Remove')}
                  </button>
                </div>
              )}
              {assigned && !complete && (
                <CertificatePicker
                  owner={owner}
                  disabled={task.busy}
                  select={(target) => {
                    report(row.name);
                    void task.run(
                      (signal) => chooseRecord(owner, row, target, signal),
                      (next) => {
                        update(next);
                        choose(undefined);
                      },
                    );
                  }}
                />
              )}
              {preview && row.selected && !complete && (
                <LocalCertificate title={row.name} selected={row.selected} />
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}
