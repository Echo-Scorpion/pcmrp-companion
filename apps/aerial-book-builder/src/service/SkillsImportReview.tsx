import { DocumentInput } from './controlledMedia/DocumentInput';
import { useId, useRef, useState } from 'react';
import { useUiText } from './interfaceLanguage';
import { formatUi, issueText } from './interfaceLanguage/issue';
import { LeanImage, LeanLoading, LeanProblem } from './LeanShared';
import type { LeanOwner } from './leanClient';
import { useLeanTask } from './leanHooks';
import { leanLabel } from './leanValues';
import type { SkillsPersonChange } from './skillsClient';
import {
  attachPortraits,
  importProblem,
  reviewPeople,
  revisePortrait,
} from './skillsImportPortraits';
import './skillsImportReview.css';

type Props = {
  owner: LeanOwner;
  rows: SkillsPersonChange[];
  save: (people: SkillsPersonChange[]) => void;
  saveError: string;
  existing: ReadonlySet<string>;
  recheck?: { error?: string; reload: () => void };
  cancel: () => void;
};

// Mounted only for one preview. The spreadsheet draft never contains an image.
// Editing the list or leaving this screen unmounts the review and aborts its reader.
export function SkillsImportReview({
  owner,
  rows,
  save,
  saveError,
  existing,
  recheck,
  cancel,
}: Props) {
  const t = useUiText();
  const instructions = useId();
  const chooser = useRef<HTMLInputElement>(null);
  const read = useLeanTask();
  const [review, setReview] = useState(() => reviewPeople(rows));
  const matched = review.filter(({ person }) => person.photo).length;
  const problem = importProblem(review, owner.context);
  const conflict = review.find(({ person }) => existing.has(person.employee_id))?.person
    .employee_id;
  const blocked = !!(read.busy || read.error || problem || recheck || conflict);
  const sample = review[0].person.employee_id;

  function choose(files: File[]) {
    if (!files.length || read.busy) return;
    void read.run(
      (signal) => attachPortraits(review, files, owner.context, signal),
      (next) => {
        if (!owner.valid()) {
          owner.lost();
          return;
        }
        setReview(next);
      },
    );
  }

  return (
    <>
      <p>
        {t(
          'These people will have training records only. Link sign-ins one at a time after checking each identity.',
        )}
      </p>
      <div className="lean-stack tight skills-import-photos">
        <div id={instructions} className="lean-stack tight">
          <p>
            {formatUi(
              t(
                'Photos are optional. Match each file to an employee ID. For {id}, choose {file}. Keep any leading zeros.',
              ),
              { id: sample, file: sample + '.jpg' },
            )}
          </p>
          <small>
            {t(
              'Use a photo you have permission to share with Skills supervisors. It stays off the shared station display.',
            )}
          </small>
          <small>
            {t(
              'Choose PNG or JPEG files up to 10 MB each. The list and resized photos must fit in 256 KB together. Editing the list clears every photo match.',
            )}
          </small>
        </div>
        <div className="lean-actions">
          <DocumentInput
            label={t('Choose employee photos')}
            portraitTargets={review
              .filter(({ person }) => !person.photo)
              .map(({ person }) => ({ id: person.employee_id, name: person.employee }))}
            ref={chooser}
            multiple
            accept=".png,.jpg,.jpeg,image/png,image/jpeg"
            aria-describedby={instructions}
            disabled={read.busy}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              choose(files);
            }}
          />
          {matched > 0 && (
            <button
              type="button"
              disabled={read.busy}
              onClick={() => {
                const remaining = new Set(review.map(({ person }) => person.employee_id));
                setReview(reviewPeople(rows.filter((row) => remaining.has(row.employee_id))));
                read.clearError();
                chooser.current?.focus();
              }}
            >
              {t('Remove all photos')}
            </button>
          )}
        </div>
        <span role="status">
          {read.busy
            ? t('Reading photo…')
            : formatUi(t('Rows with photos · {matched} of {total}'), {
                matched,
                total: review.length,
              })}
        </span>
        {read.error && (
          <div className="lean-stack tight">
            <LeanProblem message={read.error} />
            <div className="lean-actions">
              <span>{t('No photos from this selection were added.')}</span>
              <button
                type="button"
                onClick={() => {
                  read.clearError();
                  chooser.current?.focus();
                }}
              >
                {t('Discard rejected files')}
              </button>
            </div>
          </div>
        )}
      </div>

      {recheck ? (
        <LeanLoading {...recheck} />
      ) : conflict ? (
        <div className="lean-stack tight">
          <LeanProblem
            message={formatUi(
              t('{id} already exists. Edit that person or remove the duplicate row.'),
              { id: conflict },
            )}
          />
          {review.length > 1 && (
            <div className="lean-actions">
              <button
                type="button"
                disabled={read.busy}
                onClick={() => {
                  setReview((current) =>
                    current.filter(({ person }) => person.employee_id !== conflict),
                  );
                  chooser.current?.focus();
                }}
              >
                {formatUi(t('Skip {id} in this import'), { id: conflict })}
              </button>
            </div>
          )}
        </div>
      ) : null}
      <LeanProblem message={problem ? issueText(problem, t) : saveError} />
      <div className="lean-actions">
        <button
          type="button"
          className="lean-primary"
          disabled={blocked}
          onClick={() => {
            if (!blocked) save(review.map(({ person }) => person));
          }}
        >
          {review.length === 1
            ? t('Save 1 record')
            : [t('Save'), review.length, t('records')].join(' ')}
        </button>
        <button type="button" onClick={cancel}>
          {t('Cancel')}
        </button>
      </div>
      <div
        className="lean-scroll skills-import-scroll"
        tabIndex={0}
        role="region"
        aria-label={t('New training records')}
      >
        <table className="lean-table skills-import-table" aria-label={t('New training records')}>
          <thead>
            <tr>
              <th scope="col">{t('Employee ID')}</th>
              <th scope="col">{t('Name')}</th>
              <th scope="col">{t('Employee photo')}</th>
              <th scope="col">{t('Station')}</th>
              <th scope="col">{t('Shift')}</th>
              <th scope="col">{t('Clock / department / tags')}</th>
            </tr>
          </thead>
          <tbody>
            {review.map(({ person, fileName }) => {
              const { employee_id: id, photo, details } = person;
              return (
                <tr key={id}>
                  <th scope="row">
                    <bdi>{id}</bdi>
                  </th>
                  <td>
                    <bdi>{person.employee}</bdi>
                  </td>
                  <td>
                    {photo ? (
                      <div className="skills-import-picture">
                        <div>
                          <LeanImage photo={photo} />
                          <small>
                            <bdi>{fileName}</bdi>
                          </small>
                        </div>
                        <label>
                          {formatUi(t('Describe photo for {id}'), { id })}
                          <input
                            value={photo.alt}
                            maxLength={96}
                            required
                            aria-invalid={!leanLabel(photo.alt)}
                            disabled={read.busy}
                            onChange={(event) => {
                              const alt = event.currentTarget.value;
                              setReview((current) => revisePortrait(current, id, alt));
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          disabled={read.busy}
                          onClick={() => {
                            setReview((current) => revisePortrait(current, id));
                            chooser.current?.focus();
                          }}
                        >
                          {formatUi(t('Remove photo for {id}'), { id })}
                        </button>
                      </div>
                    ) : (
                      <small>{t('No photo')}</small>
                    )}
                  </td>
                  <td>{person.station}</td>
                  <td>{person.shift}</td>
                  <td>
                    {[details?.clock_number, details?.department, ...(details?.tags ?? [])]
                      .filter(Boolean)
                      .join(' · ')}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
