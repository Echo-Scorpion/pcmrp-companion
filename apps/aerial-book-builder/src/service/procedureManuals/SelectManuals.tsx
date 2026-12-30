import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { draftFor } from '../controlledBatch/draft';
import { useLeanTask } from '../leanHooks';
import { download } from '../skillsEvidence/certificate';
import { columns, manifest, manualTemplate, singlePlan, type Plan } from './migration';

function initial(file: File) {
  const { code, label, title } = draftFor(file.name);
  return [file.name, code, label, title, '', 'en', '', '', '', '', '', ''];
}

export default function SelectManuals({ accept }: { accept: (plans: Plan[]) => void }) {
  const t = useUiText();
  const [files, choose] = useState<File[]>([]);
  const [sheet, pick] = useState<File>();
  const [cells, edit] = useState<string[]>([]);
  const task = useLeanTask();
  function review() {
    if (!files.length || task.busy) return;
    void task.run(async (signal) => {
      if (sheet) return manifest(sheet, files, signal, t);
      if (files.length === 1) return [singlePlan(files[0], cells, t)];
      throw Error(t('Choose the matching CSV or TSV for these manuals.'));
    }, accept);
  }
  return (
    <fieldset className="lean-stack" disabled={task.busy}>
      <h3>{t('Choose PDF or Word originals')}</h3>
      <p>
        {t(
          'Use a new procedure ID for each file. First approve the original in Documents. Then review and send the separate procedure draft for signatures.',
        )}
      </p>
      <label>
        {t('Manual files')}
        <input
          type="file"
          accept=".pdf,.docx"
          multiple
          onChange={(event) => {
            const selected = Array.from(event.target.files ?? []);
            choose(selected);
            edit(selected.length === 1 ? initial(selected[0]) : []);
            task.clearError();
          }}
        />
      </label>
      <small>
        {t(
          'Up to 500 files, 8 MiB each. Use a flat PDF up to 64 pages where images or layout are important. Choose plain Word documents up to 300 paragraphs with 4,096 characters each. Remove macros, fields and external links.',
        )}
      </small>
      <div className="lean-actions">
        <button
          type="button"
          onClick={() =>
            download(
              new Blob([manualTemplate], { type: 'text/csv;charset=utf-8' }),
              'Manuals_template.csv',
            )
          }
        >
          {t('Download CSV template')}
        </button>
      </div>
      <label>
        {t('Matching spreadsheet (required for multiple files)')}
        <input
          type="file"
          accept=".csv,.tsv"
          onChange={(event) => {
            pick(event.target.files?.[0]);
            task.clearError();
          }}
        />
      </label>
      <small>
        {t(
          'Enter file names without folders. Use a comma between tags and YYYY-MM-DD for dates. Save as UTF-8 CSV or TSV. Folder, tags and review date are optional.',
        )}
      </small>
      {files.length === 1 && !sheet && (
        <div className="lean-fields">
          {columns.map(
            (name, i) =>
              i > 0 && (
                <label key={name}>
                  {t(name)}
                  {i >= 9 ? (
                    <textarea
                      rows={2}
                      value={cells[i]}
                      onChange={(event) =>
                        edit(
                          cells.map((value, index) => (index === i ? event.target.value : value)),
                        )
                      }
                    />
                  ) : (
                    <input
                      type={i === 8 ? 'date' : 'text'}
                      value={cells[i]}
                      onChange={(event) =>
                        edit(
                          cells.map((value, index) => (index === i ? event.target.value : value)),
                        )
                      }
                    />
                  )}
                </label>
              ),
          )}
        </div>
      )}
      {task.error && (
        <p role="alert" className="lean-problem">
          {task.error}
        </p>
      )}
      <div className="lean-actions">
        <button
          type="button"
          className="lean-primary"
          disabled={!files.length || (files.length > 1 && !sheet)}
          onClick={review}
        >
          {t('Review file matches')}
        </button>
        <small>{t('Reviewing matches does not upload any files.')}</small>
      </div>
    </fieldset>
  );
}
