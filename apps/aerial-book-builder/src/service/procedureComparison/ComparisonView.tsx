import { useUiText, type UiText } from '../interfaceLanguage';
import { useMemo, useState } from 'react';
import type { ProcedureResponse } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { IllustratedStep } from '../ProcedureSheet';
import { RevisionDetails } from '../RevisionDetails';
import { SourceReference } from '../InstructionSources';
import { displayedProcedure, languageName } from '../procedureWork';
import { SopCoverReview } from '../SopCover';
import { compareContent, type Difference } from './comparison';
import './comparison.css';

type Props = {
  owner: LeanOwner;
  earlier: ProcedureResponse;
  later: ProcedureResponse;
  only?: boolean;
  initialLanguage?: string;
};

function describe(row: Difference, t: UiText) {
  const { kind, before, after, fields, translations } = row;
  const position =
    before !== undefined && after !== undefined && before !== after
      ? before + 1 + ' → ' + (after + 1)
      : String((after ?? before!) + 1);
  const label =
    kind === 'added'
      ? t('Added')
      : kind === 'removed'
        ? t('Removed')
        : kind === 'moved'
          ? t('Moved')
          : kind === 'uncertain'
            ? t('Check position')
            : '';
  const prefix =
    kind === 'uncertain' && before === undefined
      ? t('Later step') + ' '
      : kind === 'uncertain' && after === undefined
        ? t('Earlier step') + ' '
        : t('Step') + ' ';
  return [
    prefix + position,
    label,
    ...fields.map(t),
    ...translations.map(
      ({ language, fields }) => languageName(language) + ' · ' + fields.map(t).join(', '),
    ),
  ]
    .filter(Boolean)
    .join(' · ');
}

function rowFor(row: Difference, language: string, source: string) {
  return (
    row.kind !== 'edited' ||
    row.technical ||
    (language === source && !!row.fields.length) ||
    row.translations.some((item) => item.language === language)
  );
}

export function ComparisonView({ owner, earlier, later, only = false, initialLanguage }: Props) {
  const t = useUiText();
  const [changesOnly, filter] = useState(only);
  const [picked, choose] = useState<string>();
  const result = useMemo(
    () =>
      compareContent(
        earlier.content,
        later.content,
        owner.supervise ? earlier.approvers : undefined,
        owner.supervise ? later.approvers : undefined,
        t,
      ),
    [earlier, later, owner.supervise, t],
  );
  const versions = [earlier, later];
  const languages = [...new Set(versions.flatMap((item) => item.selected.languages))];
  const changes = result.rows.filter((row) => row.kind !== 'same');
  const source = later.content.language;
  const editedLanguages = languages.filter(
    (code) =>
      versions.some((item) => !item.selected.languages.includes(code)) ||
      changes.some(
        (row) =>
          (code === source && !!row.fields.length) ||
          row.translations.some((translation) => translation.language === code),
      ),
  );
  const preferred = initialLanguage ?? source;
  const focus = changesOnly && !changes.some((row) => rowFor(row, preferred, source));
  const language = picked ?? (focus ? editedLanguages[0] : undefined) ?? preferred;
  const copies = versions.map(({ content, selected }) =>
    selected.languages.includes(language) ? displayedProcedure(content, language) : null,
  );
  const showWholeCopy = !changesOnly || copies.includes(null);
  const visible = changes.filter((row) => rowFor(row, language, source));
  const uncertain = changes.some((row) => row.kind === 'uncertain');
  function illustrate(side: number, index: number) {
    const { selected, links_changed } = versions[side];
    const step = copies[side]?.steps[index];
    if (!step) return null;
    return (
      <div lang={language} key={selected.revision + '-' + index}>
        <IllustratedStep
          owner={owner}
          fullImages={versions[side].content.paper?.full_images}
          source={selected}
          language={language}
          step={step}
          index={index}
          changed={links_changed}
        />
        {owner.supervise && owner.documents && step.document_source && (
          <SourceReference source={step.document_source} />
        )}
      </div>
    );
  }
  return (
    <section className="lean-stack sop-comparison" aria-label={t('Compare revisions')}>
      <div className="lean-line">
        <div>
          <b>
            {t('Revision')} {earlier.selected.revision} → {later.selected.revision}
          </b>
        </div>
        <div className="lean-actions">
          <label className="lean-check">
            <input
              type="checkbox"
              checked={changesOnly}
              onChange={(event) => filter(event.target.checked)}
            />
            {t('Changes only')}
          </label>
          <label className="sop-comparison-language">
            {t('Compare language')}
            <select value={language} onChange={(event) => choose(event.target.value)}>
              {languages.map((code) => (
                <option key={code} value={code}>
                  {languageName(code)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {editedLanguages.some((code) => code !== language) && (
        <div className="lean-actions">
          {editedLanguages
            .filter((code) => code !== language)
            .map((code) => (
              <button
                type="button"
                key={code}
                onClick={() => {
                  choose(code);
                  filter(true);
                }}
              >
                {t('Show')} {languageName(code)} {t('changes')}
              </button>
            ))}
        </div>
      )}
      {uncertain && (
        <p className="lean-caution">
          {t(
            'Some steps repeat or have conflicting matches. Check both copies before deciding which steps moved.',
          )}
        </p>
      )}
      {changes.some((row) => row.kind === 'added') &&
        changes.some((row) => row.kind === 'removed') && (
          <small>
            {t(
              'When both the title and wording change completely, a rewrite can appear as a removal and an addition.',
            )}
          </small>
        )}
      {!!result.details.length && (
        <div className="lean-scroll">
          <table className="lean-table" aria-label={t('Changed procedure settings')}>
            <thead>
              <tr>
                <th scope="col">{t('Changed setting')}</th>
                {versions.map(({ selected }) => (
                  <th scope="col" key={selected.revision}>
                    {t('Revision')} {selected.revision}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.details.map((item) => (
                <tr key={item.field}>
                  <th scope="row">{item.field}</th>
                  <td>{item.before}</td>
                  <td>{item.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {showWholeCopy && changes.length > 6 ? (
        <details>
          <summary>
            {t('Review')} {changes.length} {t('step changes')}
          </summary>
          <ul>
            {changes.map((row) => (
              <li key={String(row.before) + '/' + row.after}>{describe(row, t)}</li>
            ))}
          </ul>
        </details>
      ) : (
        showWholeCopy &&
        !!changes.length && (
          <p className="sop-comparison-list">
            {changes.map((row) => describe(row, t)).join('  /  ')}
          </p>
        )
      )}
      {changesOnly && !showWholeCopy && !visible.length && (
        <p className="lean-note">
          {t('No step changes in')} {languageName(language)}.
        </p>
      )}
      {!changesOnly && !changes.length && !result.details.length && !result.coverChanged && (
        <p>{t('No step or translation changes.')}</p>
      )}
      <div className="sop-translation sop-compare">
        {versions.map(({ content, selected, approvers }, side) => {
          const local = copies[side];
          return (
            <div key={selected.revision} className="lean-stack tight">
              <h4>
                {t('Revision')} {selected.revision} · {local?.title ?? content.title}
              </h4>
              <span>
                {t(selected.status)} · {content.station} · {selected.signoffs} {t('required')}
              </span>
              <RevisionDetails
                detail={versions[side]}
                language={language}
                supervise={owner.supervise}
              />
              {owner.supervise && !!approvers?.length && (
                <small>
                  {t('Assigned reviewers')} ·{' '}
                  {approvers.map((p) => p.name ?? t('Unassigned reviewer')).join(', ')}
                </small>
              )}
              {(!changesOnly || result.coverChanged) && <SopCoverReview content={content} />}
              {!local ? (
                <p className="lean-caution">
                  {t('No')} {languageName(language)} {t('copy on this revision.')}
                </p>
              ) : (
                showWholeCopy && local.steps.map((_, index) => illustrate(side, index))
              )}
            </div>
          );
        })}
      </div>
      {!showWholeCopy &&
        visible.map((row) => (
          <article className="sop-comparison-change" key={String(row.before) + '/' + row.after}>
            <h4>{describe(row, t)}</h4>
            <div className="sop-translation sop-compare">
              {[row.before, row.after].map((index, side) => (
                <div key={side}>
                  <small>
                    {t('Revision')} {versions[side].selected.revision}
                  </small>
                  {index === undefined ? (
                    <p className="lean-muted">
                      {row.kind === 'uncertain'
                        ? t('No reliable match.')
                        : side === 0
                          ? t('Added in the later revision.')
                          : t('Removed in the later revision.')}
                    </p>
                  ) : (
                    illustrate(side, index)
                  )}
                </div>
              ))}
            </div>
          </article>
        ))}
    </section>
  );
}
