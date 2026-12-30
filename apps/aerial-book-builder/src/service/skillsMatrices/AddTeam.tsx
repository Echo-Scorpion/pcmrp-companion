import { issueText } from '../interfaceLanguage/issue';
import { useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import { LeanLoading, LeanProblem } from '../LeanShared';
import { useLeanData, useLeanTask } from '../leanHooks';
import { useLeanDraft } from '../leanDrafts';
import { leanCode } from '../leanValues';
import type { LeanOwner } from '../leanClient';
import { training } from '../skillsClient';
import { download } from '../skillsEvidence/certificate';
import { peopleHeader, personHeader } from '../skillsTools';
import type { SkillsMatrixPerson } from '../generated/types.gen';
import type { MatrixDraft } from './matrixDraft';
import { planPeople, singlePerson } from './teamImport';

type Props = {
  owner: LeanOwner;
  mode: 'one' | 'csv';
  value: MatrixDraft;
  people: SkillsMatrixPerson[];
  finish: (changes?: Partial<MatrixDraft>) => void;
};
const blank = { employee_id: '', employee: '', station: '', shift: '' };

export function AddTeam({ owner, mode, value, people, finish }: Props) {
  const t = useUiText();
  const roster = useLeanData(owner, training.roster, {}, owner.supervise);
  const [draft, set, discard] = useLeanDraft(['skills-import', 'matrix', value.matrix_id, mode], {
    text: '',
    person: blank,
  });
  const task = useLeanTask();
  const [error, warn] = useState('');
  const [review, show] = useState<ReturnType<typeof planPeople>>();
  function update(part: Partial<typeof draft>) {
    set({ ...draft, ...part });
    show(undefined);
    warn('');
    task.clearError();
  }
  function preview() {
    if (!roster.data) return;
    const known = new Set(people.map((p) => p.employee_id));
    const unavailable = new Set(
      roster.data.people
        .filter((p) => p.archived || !known.has(p.employee_id))
        .map((p) => p.employee_id),
    );
    try {
      // The form is always one record, even if every value resembles a heading.
      const text = mode === 'csv' ? draft.text : personHeader + '\n' + singlePerson(draft.person);
      show(planPeople(text, value, people, unavailable));
      warn('');
    } catch (e) {
      warn(e instanceof Error ? issueText(e, t) : t('Check the four columns.'));
    }
  }
  function done(apply: boolean) {
    if (!owner.valid()) return;
    discard();
    finish(apply ? review?.change : undefined);
  }
  return (
    <fieldset className="lean-panel lean-stack" disabled={task.busy}>
      <h3>
        {mode === 'csv' ? t('Add people from a spreadsheet') : t('Add a person')} ·{' '}
        {value.name || t('New matrix')}
      </h3>
      <p>
        {t(
          'Create training records when the matrix is saved. No sign-ins, assignments or levels will be added.',
        )}
      </p>
      {mode === 'one' ? (
        <div className="lean-fields">
          {(
            [
              ['employee_id', 'Employee ID'],
              ['employee', 'Employee name'],
              ['station', 'Station'],
              ['shift', 'Shift'],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              {t(label)}
              <input
                value={draft.person[key]}
                maxLength={key === 'employee_id' ? 31 : 96}
                onChange={(event) =>
                  update({
                    person: {
                      ...draft.person,
                      [key]:
                        key === 'employee_id' ? leanCode(event.target.value) : event.target.value,
                    },
                  })
                }
              />
            </label>
          ))}
        </div>
      ) : (
        <>
          <p>
            {t(
              'Copy up to 100 rows from Excel or choose a CSV file. Start with four columns or use the template for clock numbers, departments and tags.',
            )}
          </p>
          <div className="lean-actions">
            <button
              type="button"
              onClick={() =>
                download(
                  new Blob([peopleHeader + '\r\n'], { type: 'text/csv;charset=utf-8' }),
                  'Skills_people_template.csv',
                )
              }
            >
              {t('Download CSV template')}
            </button>
            <label>
              {t('Choose a CSV or tab-separated file')}
              <input
                type="file"
                accept=".csv,.tsv,.txt"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  show(undefined);
                  if (file.size > 256 * 1024) {
                    warn(t('Choose a file smaller than 256 KB.'));
                    return;
                  }
                  void task.run(
                    () => file.text(),
                    (text) => update({ text }),
                  );
                }}
              />
            </label>
          </div>
          <small>
            {t(
              'Keep the template header. Use | between tags and format clock numbers as text to keep leading zeros.',
            )}
          </small>
          <label>
            {t('Paste people')}
            <textarea
              rows={5}
              maxLength={100000}
              value={draft.text}
              placeholder={'Employee ID,Name,Station,Shift\nE-18,Jules Vale,Bay 4,Day'}
              onChange={(e) => update({ text: e.target.value })}
            />
          </label>
        </>
      )}
      <small>
        {t(
          'Existing people must match their saved ID, name, station and shift. Their profiles will stay unchanged.',
        )}
      </small>
      {!roster.data && <LeanLoading {...roster} />}
      {!!review && (
        <div className="lean-scroll">
          <table className="lean-table" aria-label={t('Preview people')}>
            <thead>
              <tr>
                <th>{t('Employee ID')}</th>
                <th>{t('Name')}</th>
                <th>{t('Station')}</th>
                <th>{t('Shift')}</th>
                <th>{t('Clock / department / tags')}</th>
                <th>{t('Next step')}</th>
              </tr>
            </thead>
            <tbody>
              {review.entries.map(({ record, already, existing }) => (
                <tr key={record.employee_id}>
                  <th scope="row">{record.employee_id}</th>
                  <td>{record.employee}</td>
                  <td>{record.station}</td>
                  <td>{record.shift}</td>
                  <td>
                    {[
                      record.details?.clock_number,
                      record.details?.department,
                      ...(record.details?.tags ?? []),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </td>
                  <td>
                    {already
                      ? t('Already selected')
                      : existing
                        ? t('Use existing record')
                        : t('New training record')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <LeanProblem message={error || task.error} />
      <div className="lean-actions">
        {review ? (
          <button type="button" className="lean-primary" onClick={() => done(true)}>
            {t('Add to matrix draft')}
          </button>
        ) : (
          <button type="button" className="lean-primary" disabled={!roster.data} onClick={preview}>
            {t('Preview people')}
          </button>
        )}
        <button type="button" onClick={() => done(false)}>
          {t('Cancel')}
        </button>
      </div>
    </fieldset>
  );
}
