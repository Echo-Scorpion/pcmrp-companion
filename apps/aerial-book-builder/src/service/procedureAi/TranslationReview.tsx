import { formatUi } from '../interfaceLanguage/issue';
import { fieldName } from '../procedureLanguage/fieldLabels';
import { useUiText, useUiLanguage } from '../interfaceLanguage';
import { useContext, useMemo, useState } from 'react';
import type { ProcedureContent, ProcedureTranslation, SopTextMark } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { FormattedField } from '../procedureFormatting/FormattedField';
import { FormattedText } from '../procedureFormatting/FormattedText';
import { languageNameIn } from '../procedureWork';
import { ModelAction } from './ModelAction';
import { extraLanguages, translationPack } from './pack';
import { OptionalLanguages } from './OptionalLanguages';
import {
  applyModelTranslation,
  translateBlanks,
  translationBlock,
  revisedRows,
  type Edits,
} from './translation';
import { LocalModels, useModel } from './useModel';

type Props = {
  owner: LeanOwner;
  draft: ProcedureContent;
  local: ProcedureTranslation;
  apply: (value: ProcedureTranslation) => void;
};
type Row = ReturnType<typeof revisedRows>[number];

export function ProposedField({
  row,
  source,
  target,
  checked,
  toggle,
  change,
  comparison,
}: {
  row: Row;
  source: string;
  target: string;
  checked: boolean;
  toggle: () => void;
  change: (text: string, marks?: SopTextMark[]) => void;
  comparison?: React.ReactNode;
}) {
  const t = useUiText();
  const name = fieldName(row.step, t) + ' · ' + fieldName(row.field, t);
  const label = formatUi(t('Proposed {field}'), { field: name });
  return (
    <div className="sop-translation">
      <div className="lean-stack tight">
        <label className="lean-check">
          <input type="checkbox" checked={checked} disabled={!row.proposed} onChange={toggle} />
          <strong>
            {t('Use')} {name}
          </strong>
        </label>
        <p dir="auto" lang={source} className={row.field === 'Warning' ? 'lean-alert' : undefined}>
          <FormattedText text={row.original} marks={row.sourceMarks} />
        </p>
        {comparison}
      </div>
      <div className="lean-stack tight">
        {row.format ? (
          <FormattedField
            label={label}
            value={row.text}
            lang={target}
            marks={row.marks}
            change={change}
            rows={3}
          />
        ) : (
          <label>
            {label}
            {row.limit === 96 ? (
              <input
                lang={target}
                dir="auto"
                value={row.text}
                maxLength={row.limit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
                onChange={(e) => change(e.target.value)}
              />
            ) : (
              <textarea
                lang={target}
                dir="auto"
                rows={3}
                value={row.text}
                maxLength={row.limit}
                onChange={(e) => change(e.target.value)}
              />
            )}
          </label>
        )}
        {!!row.marks.length && (
          <p dir="auto" lang={target}>
            <FormattedText text={row.text} marks={row.marks} />
          </p>
        )}
        {row.checkEmphasis && (
          <small className="lean-caution">
            {t('Check emphasis. Only uniquely matched phrases keep their styling.')}
          </small>
        )}
        {row.individual && row.proposed && (
          <small className="lean-caution">
            {t('Check this field individually before using it.')}
          </small>
        )}
        {row.issue && (
          <small className="lean-alert">
            {t(row.issue)}
            {row.issue === 'Character limit exceeded.' && ' (' + row.limit + ')'}
          </small>
        )}
        {row.numbers && (
          <div className="lean-stack tight">
            <small>
              {t('Original values')} · <bdi>{row.numbers.before.join(' · ') || '—'}</bdi>
            </small>
            <small>
              {t('Proposed values')} · <bdi>{row.numbers.after.join(' · ') || '—'}</bdi>
            </small>
          </div>
        )}
        {row.meaning && (
          <small className="lean-alert">
            {row.meaning === 'term'
              ? t(
                  'Check this technical term. The translation may describe a household item. Correct the text before using it.',
                )
              : t('Check the negative instruction. The proposed wording may reverse its meaning.')}
          </small>
        )}
      </div>
    </div>
  );
}

function Preview({
  draft,
  local,
  apply,
  owner,
  preview,
  provider,
  close,
}: Props & {
  preview: Awaited<ReturnType<typeof translateBlanks>>;
  provider: string;
  close: () => void;
}) {
  const t = useUiText();
  const [selected, select] = useState<number[]>([]);
  const [edits, edit] = useState<Edits>(new Map());
  const [problem, warn] = useState('');
  const rows = useMemo(() => revisedRows(preview, edits), [preview, edits]);
  const accepted = rows.filter((r) => r.proposed && selected.includes(r.index));
  const ordinary = rows.filter((row) => row.proposed && !row.individual);
  function insert() {
    try {
      if (!owner.supervise || !owner.valid()) throw Error();
      apply(applyModelTranslation(draft, local, preview, accepted, edits));
      close();
    } catch {
      warn(
        t(
          'The draft or your access changed. Discard these suggestions and reopen the translation.',
        ),
      );
    }
  }
  return (
    <fieldset className="lean-stack tight">
      <legend>
        {t('Review on-device translation ·')} {draft.language} {t('to')} {local.language}
      </legend>
      <p>
        {provider}{' '}
        {t(
          '· Check meaning and emphasis with a fluent reader. Review instructions, warnings and values one by one.',
        )}
      </p>
      <div className="lean-actions">
        <button
          type="button"
          disabled={!ordinary.length}
          onClick={() => select([...new Set([...selected, ...ordinary.map((r) => r.index)])])}
        >
          {t('Select plain titles and choices')}
        </button>
        <button type="button" disabled={!selected.length} onClick={() => select([])}>
          {t('Clear selections')}
        </button>
        <small role="status">
          {accepted.length} {t('of')} {rows.length} {t('proposed fields selected')}
        </small>
      </div>
      <div className="sop-language-list">
        {rows.map((row) => (
          <ProposedField
            key={row.index}
            row={row}
            source={draft.language}
            target={local.language}
            checked={!!row.proposed && selected.includes(row.index)}
            toggle={() =>
              select(
                selected.includes(row.index)
                  ? selected.filter((n) => n !== row.index)
                  : [...selected, row.index],
              )
            }
            change={(text, marks) => {
              edit(new Map(edits).set(row.index, { text, marks }));
              select(selected.filter((n) => n !== row.index));
            }}
          />
        ))}
      </div>
      <div className="lean-actions">
        <button type="button" disabled={!accepted.length || !!problem} onClick={insert}>
          {t('Add reviewed translations to draft')}
        </button>
        <button type="button" onClick={close}>
          {t('Discard translations')}
        </button>
      </div>
      {problem && <p role="alert">{problem}</p>}
    </fieldset>
  );
}

function Prepare({ reload, ...props }: Props & { reload: () => void }) {
  const t = useUiText();
  const locale = useUiLanguage();
  const { draft, local, owner } = props;
  const source = useMemo(
    () => ({ draft, local, blocked: translationBlock(draft, local) }),
    [draft, local],
  );
  const { action, result, provider } = useModel(
    { kind: 'translate', language: draft.language, target: local.language },
    source,
    owner.supervise && owner.valid()
      ? source.blocked
      : 'Reopen the draft with Procedures author access.',
    (model, signal) => translateBlanks(model, signal, draft, local),
  );
  const name = provider ?? t('On-device translator');
  if (result) return <Preview {...props} preview={result} provider={name} close={action.reset} />;
  return (
    <>
      <ModelAction
        action={action}
        label={formatUi(t('Translate blank fields to {language}'), {
          language: languageNameIn(local.language, locale),
        })}
        detail={
          name +
          ' · ' +
          t('Review and edit suggestions before adding them. Existing entries stay in place.')
        }
      />
      {!source.blocked &&
        !action.busy &&
        (action.reason || action.error) &&
        extraLanguages(draft.language, local.language) &&
        owner.supervise &&
        owner.valid() && (
          <OptionalLanguages
            key={draft.language + '|' + local.language}
            owner={owner}
            ready={reload}
          />
        )}
    </>
  );
}

export function OnDeviceTranslation(props: Props) {
  const models = useContext(LocalModels);
  const [generation, reload] = useState(0);
  const { owner } = props;
  const available = useMemo(() => [...models, translationPack(owner)], [models, owner]);
  return (
    <LocalModels.Provider value={available}>
      <Prepare key={generation} {...props} reload={() => reload((n) => n + 1)} />
    </LocalModels.Provider>
  );
}
