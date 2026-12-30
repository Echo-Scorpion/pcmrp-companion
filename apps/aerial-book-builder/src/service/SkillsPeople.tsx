import { formatUi, issueText } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { Plus, Upload } from 'lucide-react';
import { LeanLoading, LeanPhotoInput, LeanProblem } from './LeanShared';
import { useLeanData, useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { isStaleRecord } from './leanClient';
import { leanId, leanIdHint } from './leanValues';
import {
  training,
  type SkillsAccount,
  type SkillsPersonChange,
  type SkillsProfile,
} from './skillsClient';
import { parsePeople, peopleHeader, employeeCode, employeeDetailsProblem } from './skillsTools';
import { SkillsImportReview } from './SkillsImportReview';
import { Portrait } from './skillsEvidence/FileControls';
import { download } from './skillsEvidence/certificate';
import type { TrainingProps } from './SkillsTraining';

type EditorProps = TrainingProps & { done: (notice?: string) => void };

function PersonEditor({
  owner,
  done,
  person,
  accounts,
}: EditorProps & {
  person?: SkillsProfile;
  accounts: SkillsAccount[];
}) {
  const t = useUiText();
  const task = useLeanTask();
  const [value, set, discard, restored] = useLeanDraft<SkillsPersonChange>(
    ['skills-people', person?.employee_id, person?.version],
    {
      employee_id: person?.employee_id ?? '',
      employee: person?.employee ?? '',
      shift: person?.shift ?? '',
      station: person?.station ?? '',
      expected_version: person?.version ?? '0',
      account_sid: person?.account_sid ?? null,
      archived: person?.archived ?? false,
      ...(person?.details ? { details: person.details } : {}),
    },
  );
  const [verified, verify] = useState(false);
  const [reading, read] = useState(false);
  const issue = employeeDetailsProblem(value.details);
  const problem = issue && t(issue);
  const link = accounts.find((account) => account.sid === value.account_sid);
  function change(part: Partial<SkillsPersonChange>) {
    verify(false);
    set({ ...value, ...part });
  }
  const newLink = value.account_sid && value.account_sid !== person?.account_sid;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || reading || !leanId.test(value.employee_id) || (newLink && !verified)) return;
        void task.run(
          (signal) => training.people(owner, { people: [value] }, signal, discard),
          () => {
            discard();
            done(
              value.employee +
                (value.archived
                  ? ' ' + t('archived. The history is still available.')
                  : ' ' + t('saved.')),
            );
          },
        );
      }}
    >
      <fieldset className="lean-stack lean-panel" disabled={task.busy || reading}>
        <h3>{person ? t('Edit training record') : t('Add a person')}</h3>
        {restored && (
          <p role="status" className="lean-note">
            {t('Your unsaved changes are here. Check the sign-in before saving.')}
          </p>
        )}
        <p>
          {t(
            'Use the clock number or employee ID already on the matrix. Leave the sign-in blank for someone who only needs a record.',
          )}
        </p>
        <div className="lean-fields">
          <label>
            {t('Employee ID')}
            <input
              required
              maxLength={31}
              value={value.employee_id}
              disabled={!!person}
              placeholder="E-18"
              title={leanIdHint}
              pattern="[A-Z0-9][A-Z0-9._\-]{0,30}"
              onChange={(e) => change({ employee_id: employeeCode(e.target.value) })}
            />
          </label>
          <label>
            {t('Employee name')}
            <input
              required
              maxLength={96}
              value={value.employee}
              onChange={(e) => change({ employee: e.target.value })}
            />
          </label>
          <label>
            {t('Station')}
            <input
              required
              maxLength={96}
              placeholder={t('Bay 4')}
              value={value.station}
              onChange={(e) => change({ station: e.target.value })}
            />
          </label>
          <label>
            {t('Shift')}
            <input
              required
              maxLength={96}
              placeholder={t('Day')}
              value={value.shift}
              onChange={(e) => change({ shift: e.target.value })}
            />
          </label>
        </div>
        <div className="lean-fields">
          <label>
            {t('Clock number (optional)')}
            <input
              maxLength={32}
              value={value.details?.clock_number ?? ''}
              onChange={(e) =>
                change({ details: { ...value.details, clock_number: e.target.value || null } })
              }
            />
          </label>
          <label>
            {t('Department (optional)')}
            <input
              maxLength={96}
              value={value.details?.department ?? ''}
              onChange={(e) =>
                change({ details: { ...value.details, department: e.target.value || null } })
              }
            />
          </label>
          <label>
            {t('Employee tags (optional)')}
            <input
              maxLength={1163}
              placeholder={t('Relief | First aid')}
              value={value.details?.tags?.join('|') ?? ''}
              onChange={(e) =>
                change({
                  details: {
                    ...value.details,
                    tags: e.target.value ? e.target.value.split('|') : [],
                  },
                })
              }
            />
          </label>
        </div>
        <small>
          {t(
            'Separate tags with a vertical bar (|). The employee ID stays the same when a clock number or department changes.',
          )}
        </small>
        <details>
          <summary>
            {t('Employee photo ·')}{' '}
            {value.photo
              ? t('New photo')
              : value.remove_photo
                ? t('Will remove')
                : person?.has_photo
                  ? t('On file')
                  : t('Optional')}
          </summary>
          <p>
            {t(
              'Use a photo you have permission to share with Skills supervisors. It stays off the shared station display.',
            )}
          </p>
          {person?.has_photo && !value.photo && (
            <>
              <Portrait
                owner={owner}
                name={person.employee}
                employee={person.employee_id}
                version={person.version}
              />
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={!!value.remove_photo}
                  onChange={(e) => change({ remove_photo: e.target.checked })}
                />
                {t('Remove the saved photo from the current profile')}
              </label>
            </>
          )}
          <LeanPhotoInput
            labels={{
              checkPhoto: person?.has_photo ? t('Replace employee photo') : t('Employee photo'),
              caption: t('Describe the employee photo'),
              remove: t('Discard new photo'),
            }}
            photo={value.photo}
            reading={read}
            change={(photo) => change({ photo: photo ?? undefined, remove_photo: undefined })}
          />
        </details>
        <label>
          {t('Companion sign-in')}
          <select
            value={value.account_sid ?? ''}
            onChange={(e) => {
              const account = accounts.find((a) => a.sid === e.target.value);
              change({
                account_sid: account?.sid ?? null,
                employee: value.employee || account?.name.split('\\').at(-1) || '',
              });
            }}
          >
            <option value="">{t('Record only · no personal sign-in')}</option>
            {value.account_sid && !link && (
              <option value={value.account_sid}>
                {t('Previous sign-in · access unavailable')}
              </option>
            )}
            {accounts.map((a) => (
              <option key={a.sid} value={a.sid}>
                {a.name} · {a.sid.split('-').at(-1)}
              </option>
            ))}
          </select>
        </label>
        <p className="lean-muted">
          {t(
            'Only people who already have Skills access appear here. Linking a sign-in lets that person see their own targets and courses. It grants no access to other pages.',
          )}
        </p>
        {newLink && (
          <label className="lean-check">
            <input
              type="checkbox"
              required
              checked={verified}
              onChange={(e) => verify(e.target.checked)}
            />
            {t('I checked that')} {link?.name} {t('is the sign-in for')}{' '}
            {value.employee || t('this person')} ({value.employee_id}
            {t('). This ID stays tied to that account.')}
          </label>
        )}
        {person && person.version !== '0' && (
          <label className="lean-check">
            <input
              type="checkbox"
              checked={value.archived}
              onChange={(e) => change({ archived: e.target.checked })}
            />
            {t('Archive this person and pause their courses. Keep their history.')}
          </label>
        )}
        <LeanProblem message={problem || task.error} />
        <div className="lean-actions">
          <button type="submit" className="lean-primary" disabled={!!newLink && !verified}>
            {value.archived
              ? t('Archive person')
              : person?.archived
                ? t('Restore person')
                : t('Save person')}
          </button>
          <button
            type="button"
            onClick={() => {
              discard();
              done();
            }}
          >
            {t('Cancel')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function PeopleImport({ owner, done, people }: EditorProps & { people: SkillsProfile[] }) {
  const t = useUiText();
  const task = useLeanTask();
  const [text, set, discard] = useLeanDraft(['skills-import'], '');
  const [rows, preview] = useState<SkillsPersonChange[]>([]);
  // Re-read in this panel. Reloading the page would unmount the preview and
  // drop the photos before the supervisor can resolve a conflicting ID.
  const [changed, setChanged] = useState(false);
  const latest = useLeanData(owner, training.roster, {}, changed);
  const existing = new Set((latest.data?.people ?? people).map((p) => p.employee_id));
  const [error, setError] = useState('');
  function update(text: string) {
    set(text);
    preview([]);
    setError('');
    task.clearError();
  }
  function cancel() {
    discard();
    done();
  }
  function save(batch: SkillsPersonChange[]) {
    void task.run(
      async (signal) => {
        try {
          await training.people(owner, { people: batch }, signal, discard);
          return true;
        } catch (reason) {
          if (signal.aborted || !isStaleRecord(reason)) throw reason;
          setChanged(true);
          latest.reload();
          return false;
        }
      },
      (saved) => {
        if (!saved) return;
        discard();
        done(
          batch.length === 1
            ? t('1 training record added. Link a sign-in to assign courses.')
            : formatUi(t('{count} training records added. Link a sign-in to assign courses.'), {
                count: batch.length,
              }),
        );
      },
    );
  }
  return (
    <fieldset className="lean-stack lean-panel skills-import-panel" disabled={task.busy}>
      <h3>{t('Add people from a spreadsheet')}</h3>
      <p>
        {t(
          'Copy up to 100 rows from Excel or choose a CSV file. Start with four columns or use the template for clock numbers, departments and tags.',
        )}
      </p>
      <div>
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
      </div>
      <small>
        {t(
          'Keep the template header. Use | between tags and format clock numbers as text to keep leading zeros.',
        )}
      </small>
      <pre className="skills-sample">
        {'Employee ID,Name,Station,Shift\nE-18,Jules Vale,Bay 4,Day'}
      </pre>
      <label>
        {t('Choose a CSV or tab-separated file')}
        <input
          type="file"
          accept=".csv,.tsv,.txt"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            // A new list invalidates even an in-flight photo match, including on read failure.
            preview([]);
            setError('');
            task.clearError();
            if (file.size > 256 * 1024) {
              setError(t('Choose a file smaller than 256 KB.'));
              return;
            }
            void task.run(() => file.text(), update);
          }}
        />
      </label>
      <label>
        {t('Paste people')}
        <textarea
          rows={5}
          value={text}
          maxLength={100000}
          onChange={(e) => update(e.target.value)}
        />
      </label>
      {rows.length ? (
        <SkillsImportReview
          owner={owner}
          rows={rows}
          save={save}
          saveError={task.error}
          existing={existing}
          recheck={changed && !latest.data ? latest : undefined}
          cancel={cancel}
        />
      ) : (
        <>
          <LeanProblem message={error || task.error} />
          <div className="lean-actions">
            <button
              type="button"
              className="lean-primary"
              onClick={() => {
                try {
                  setError('');
                  task.clearError();
                  preview(parsePeople(text, existing));
                } catch (err) {
                  setError(err instanceof Error ? issueText(err, t) : t('Check the four columns.'));
                }
              }}
            >
              {t('Preview people')}
            </button>
            <button type="button" onClick={cancel}>
              {t('Cancel')}
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
}

export function SkillsPeople(props: TrainingProps) {
  const t = useUiText();
  const { owner, go } = props;
  const roster = useLeanData(owner, training.roster, {});
  const [search, find] = useLeanDraft(['people-search'], '');
  const [archive, showArchive] = useLeanDraft(['people-archive'], false);
  const [edit, select] = useLeanDraft<string | null>(['people-mode'], null);
  const [notice, tell] = useState('');
  if (!roster.data) return <LeanLoading {...roster} />;
  const { people, accounts } = roster.data;
  const shown = people.filter(
    (p) =>
      p.archived === archive &&
      [
        p.employee,
        p.employee_id,
        p.station,
        p.shift,
        p.details?.clock_number,
        p.details?.department,
        ...(p.details?.tags ?? []),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  function done(message = '') {
    tell(message);
    select(null);
    if (message || edit === 'import') roster.reload();
  }
  if (edit === 'import') return <PeopleImport {...props} people={people} done={done} />;
  if (edit)
    return (
      <PersonEditor
        {...props}
        person={people.find((p) => p.employee_id === edit)}
        accounts={accounts}
        done={done}
      />
    );
  return (
    <>
      {notice && (
        <p className="lean-confirm" role="status">
          {notice}
        </p>
      )}
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Find a person, station or shift')}
          <input
            type="search"
            value={search}
            placeholder={t('Also clock number, department or tag')}
            onChange={(e) => find(e.target.value)}
          />
        </label>
        <label>
          {t('Training records')}
          <select
            value={archive ? 'archived' : 'active'}
            onChange={(e) => showArchive(e.target.value === 'archived')}
          >
            <option value="active">{t('Active')}</option>
            <option value="archived">{t('Archived')}</option>
          </select>
        </label>
        <button type="button" onClick={roster.reload}>
          {t('Refresh')}
        </button>
        <button type="button" onClick={() => select('import')}>
          <Upload size={16} />
          {t('Import people')}
        </button>
        <button type="button" className="lean-primary" onClick={() => select('new')}>
          <Plus size={16} />
          {t('Add person')}
        </button>
      </div>
      {!shown.length ? (
        <p className="lean-panel">
          {people.length
            ? t('No people match these filters.')
            : t(
                'Add a person or import a team. Link each person to their own sign-in so they can start a course.',
              )}
        </p>
      ) : (
        <div className="lean-scroll">
          <table className="lean-table skills-list" aria-label={t('People in Skills')}>
            <thead>
              <tr>
                <th>{t('Person')}</th>
                <th>{t('Station / shift')}</th>
                <th>{t('Sign-in')}</th>
                <th>{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.employee_id}>
                  <th scope="row">
                    {p.employee}
                    <small>{p.employee_id}</small>
                    {p.details?.clock_number && (
                      <small>
                        {t('Clock')} {p.details.clock_number}
                      </small>
                    )}
                    {p.has_photo && (
                      <Portrait
                        key={p.version}
                        owner={owner}
                        employee={p.employee_id}
                        version={p.version}
                        name={p.employee}
                      />
                    )}
                  </th>
                  <td>
                    {p.station} / {p.shift}
                    {p.details && (
                      <small>
                        {[p.details.department, ...(p.details.tags ?? [])]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                  </td>
                  <td>
                    {p.version === '0'
                      ? t('Matrix only')
                      : p.archived
                        ? t('Archived')
                        : p.account_sid
                          ? (accounts.find((a) => a.sid === p.account_sid)?.name ??
                            t('Access unavailable'))
                          : t('Record only')}
                  </td>
                  <td>
                    <div className="lean-actions">
                      <button type="button" onClick={() => select(p.employee_id)}>
                        {p.archived
                          ? t('View or restore')
                          : p.account_sid
                            ? t('Edit')
                            : t('Link sign-in')}
                      </button>
                      {!p.archived && p.version !== '0' && (
                        <button
                          type="button"
                          onClick={() => go({ view: 'assign', employee: p.employee_id })}
                        >
                          {t('Assign')}
                        </button>
                      )}
                      {!p.archived && p.version !== '0' && (
                        <button
                          type="button"
                          onClick={() => go({ view: 'queue', employee: p.employee_id })}
                        >
                          {t('View progress')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          go({ view: 'report', filter: { employee_id: p.employee_id } })
                        }
                      >
                        {t('History')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
