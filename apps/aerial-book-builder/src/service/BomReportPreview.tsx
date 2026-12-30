import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileDown, Printer } from 'lucide-react';
import { sidecarCall } from '../hooks/useSidecar';
import ExcelExport from './ExcelExport';
import type { BomExcelSource } from './bomStructureExcel';
import { reportWorkbook } from './engineeringExcel';
import {
  reportCsv,
  reportNames,
  type buildEngineeringReport,
  type ReportForm,
} from './engineeringBomReport';

type Report = ReturnType<typeof buildEngineeringReport>;
const purposes: Record<ReportForm, string> = {
  single: 'Direct components and quantities for this assembly.',
  exploded:
    'Every component occurrence, with the assembly path and extended quantity for this build.',
  comparison: 'Line and comment changes between the pc/MRP source and the version under review.',
  consolidated: 'Total quantities across the entire BOM, grouped by part and stock unit.',
};

export default function BomReportPreview({
  excel,
  source,
  report,
  part,
  form,
  setForm,
  independent = false,
  heading,
  purpose,
}: {
  excel?: BomExcelSource;
  source?: unknown;
  report: Report;
  part: string;
  form: ReportForm;
  setForm?: (form: ReportForm) => void;
  independent?: boolean;
  heading?: string;
  purpose?: string;
}) {
  const [saving, setSaving] = useState<'' | 'pdf' | 'csv'>('');
  const [notice, setNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  useLayoutEffect(() => {
    if (saving) dialog.current?.showModal();
    else dialog.current?.close();
  }, [saving]);
  async function save(kind: 'pdf' | 'csv') {
    if (busy.current) return;
    busy.current = true;
    setSaving(kind);
    setNotice('');
    try {
      const result =
        kind === 'pdf'
          ? await sidecarCall<{ saved: boolean }>('service.engineering.export-pdf', { part, form })
          : await sidecarCall<{ saved: boolean }>('service.engineering.export-csv', {
              csv: reportCsv(report),
            });
      if (result.saved)
        setNotice(kind === 'pdf' ? 'Engineering PDF saved.' : 'Engineering CSV saved.');
    } catch {
      setNotice(
        'Could not save the ' +
          kind.toUpperCase() +
          '. Choose a writable folder and close any open copy before retrying.',
      );
    } finally {
      busy.current = false;
      setSaving('');
    }
  }
  return (
    <>
      <div className="ea-report-toolbar">
        {!independent && setForm && (
          <label className="ea-field">
            Report
            <select
              value={form}
              onChange={(e) => {
                setForm(e.target.value as ReportForm);
                setNotice('');
              }}
            >
              {(Object.keys(reportNames) as ReportForm[]).map((k) => (
                <option key={k} value={k}>
                  {reportNames[k]}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="ea-report-actions">
          <button
            type="button"
            className="settings-button"
            onClick={() => {
              setNotice('');
              void sidecarCall('service.engineering.print', { part, form }).catch(() =>
                setNotice(
                  'Could not open the print preview. Save the PDF to print from your PDF viewer.',
                ),
              );
            }}
          >
            <Printer size={16} aria-hidden /> Print
          </button>
          <button
            type="button"
            className="settings-button ea-primary"
            onClick={() => void save('pdf')}
          >
            <FileDown size={16} aria-hidden /> Save PDF
          </button>
          <button type="button" className="settings-button" onClick={() => void save('csv')}>
            <Download size={15} aria-hidden /> Export CSV
          </button>
          <ExcelExport
            key={form}
            source={source}
            bom={excel}
            title="Save the report and its source details as an Excel workbook"
            disabled={!!saving}
            workbook={() => reportWorkbook(part, form, report)}
          />
        </div>
      </div>
      <section className="ea-preview" aria-label="Report preview">
        <header>
          <div>
            <h4>{heading ?? reportNames[form]}</h4>
            <p>
              {purpose ??
                (independent
                  ? 'All compared occurrences, including collapsed branches and unfiltered results.'
                  : purposes[form])}
            </p>
          </div>
          <span>
            {report.rows.length} {report.rows.length === 1 ? 'row' : 'rows'}
          </span>
        </header>
        <div className="ea-grid-scroll" tabIndex={0} role="region" aria-label="Report rows">
          <ReportTable form={form} report={report} />
        </div>
        <details className="ea-report-source">
          <summary>Report source and revision</summary>
          <ReportMetadata report={report} />
        </details>
      </section>
      {notice && <p role="status">{notice}</p>}
      <dialog
        className="ea-save-dialog"
        ref={dialog}
        onCancel={(e) => e.preventDefault()}
        aria-label="Saving report"
      >
        <p>Saving {saving.toUpperCase()}…</p>
      </dialog>
      {createPortal(
        <article className="ea-print">
          <h1>{heading ?? reportNames[form]}</h1>
          <ReportMetadata report={report} />
          <ReportTable form={form} report={report} />
        </article>,
        document.body,
      )}
    </>
  );
}

function ReportMetadata({ report }: { report: Report }) {
  return (
    <dl className="ea-metadata">
      {report.metadata.slice(1).map(([name, ...value], i) => (
        <div key={i}>
          <dt>{name}</dt>
          <dd>{value.filter((v) => v !== '').join(' · ')}</dd>
        </div>
      ))}
    </dl>
  );
}
function ReportTable({ form, report }: { form: ReportForm; report: Report }) {
  if (!report.rows.length)
    return (
      <p className="ea-empty">
        {form === 'comparison'
          ? 'No differences in the reviewed BOM.'
          : 'No components for this report on the selected date.'}
      </p>
    );
  if (form === 'single' || form === 'exploded')
    return (
      <table className="ea-data-grid ea-structure-table">
        <thead>
          <tr>
            <th>Item</th>
            <th>Component</th>
            <th>Qty per parent</th>
            <th>Extended qty</th>
            <th>Unit</th>
            <th>Assembly path / instructions</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map(
            (
              [
                level,
                path,
                item,
                part,
                desc,
                category,
                qty,
                extended,
                unit,
                instructions,
                from,
                to,
                rev,
              ],
              i,
            ) => (
              <tr key={i}>
                <td>{item || '—'}</td>
                <th scope="row">
                  <strong>{part}</strong>
                  <span className="ea-secondary">{desc}</span>
                  {category && <small>{category}</small>}
                </th>
                <td className="ea-number">{qty}</td>
                <td className="ea-number">{extended}</td>
                <td>{unit}</td>
                <td>
                  <span>{path}</span>
                  <small>
                    Level {level}
                    {rev && ' · Revision ' + rev}
                  </small>
                  {instructions && <span className="ea-instructions">{instructions}</span>}
                  {(from || to) && (
                    <small>
                      Effective {from || 'start'} – {to || 'ongoing'}
                    </small>
                  )}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    );
  return (
    <table className="ea-data-grid">
      <thead>
        <tr>
          {report.headers.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {report.rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
