import { RefreshCw } from 'lucide-react';
import { nextId, pickOperation } from './procedureAuthoring/choices';
import { FindChoice, PartField } from './procedureAuthoring/FindChoice';
import { SharedTagField } from './sharedTags/SharedTagField';
import { formatUi } from './interfaceLanguage/issue';
import { useUiText, type UiKey } from './interfaceLanguage';
import { SopTranslationTools } from './SopTranslationTools';
import { OfflineWriting } from './procedureAi/OfflineWriting';
import { TranslationSettings, SaveDialog } from './procedureAi/SaveTranslations';
import { useSaveTranslations } from './procedureAi/useSaveTranslations';
import { RestrictedTags } from './sharedTags/RestrictedTags';
import { RouteHint } from './procedureAccess/RouteHint';
import { OwnerField } from './procedureAccess/OwnerField';
import type { SopOwnerChange } from './generated/types.gen';
import { useApprovalRoute } from './procedureAccess/useApprovalRoute';
import { siteRoot } from './procedureSites/site';
import ShareDraft from './procedureAccess/ShareDraft';
import { handoffFrom, handoffProblem, sendHandoff } from './procedureAccess/handoff';
import { FormattedField } from './procedureFormatting/FormattedField';
import { LanguagePicker } from './procedureLanguage/LanguagePicker';
import { draftLanguages, languageOption } from './procedureLanguage/languageChoice';
import { SopColorButton } from './SopColors';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import ProcedureImport from './procedureImport';
import { StepsFromVideo } from './procedureMediaStudio/StepsFromVideo';
import { PhoneCapture } from './procedurePhone/PhoneCapture';
import { StaffDraft } from './procedurePhone/StaffDraft';
import { planGallery, replaceStaged } from './procedureMediaStudio/gallery';
import { DictateInstruction } from './procedureMediaStudio/DictateInstruction';
import { CatalogPicture } from './procedureMediaStudio/CatalogPicture';
import { room } from './procedureMediaStudio/sequence';
import { ProcedureWriting } from './procedureWriting';
import { procedureWord } from './procedureWord';
import { ArrowDown, ArrowUp, Plus, Save } from 'lucide-react';
import type {
  ProcedureCheck,
  ProcedureContent,
  ProcedureResponse,
  ProcedureStep,
  ProcedureTranslation,
  StepText,
} from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { useLeanDraft } from './leanDrafts';
import { useLeanData, useLeanTask, type ProcedureLink } from './leanHooks';
import { leanCode, leanIdHint } from './leanValues';
import { LeanHeading, LeanLoading, LeanProblem } from './LeanShared';
import { contentIssue, moveStep, newProcedure } from './procedureWork';
import { editSourceStep, insertStep, alignTranslation } from './sopAuthor';
import { addFiles, prepareInstruction, type SopAttachment, type SopFiles } from './sopFiles';
import { StepMedia, FilePicker } from './SopMedia';
import { InstructionSourcePicker } from './InstructionSourcePicker';
import { savedSourceStatus } from './instructionSourceTools';
import { DraftCheck } from './procedureLayouts/DraftCheck';
import { StepLayouts } from './procedureLayouts/StepLayouts';
import type { DraftFinding, DraftTarget } from './procedureLayouts/check';
import { correctionFor, hasTranslationText } from './procedureEditor/navigation';
import { Removal } from './procedureEditor/Removal';
import { LinkPicker, PickSupervisor, StepDetails, StepOutline } from './SopAuthorTools';
import { SopPaperSettings } from './SopPaperSettings';
import type { SopBrand } from './generated/types.gen';
import { applyBrand } from './procedurePaper/companyBrand';
import { ApplyCompanyMark, BrandStart } from './procedurePaper/CompanyMark';

export type ProcedureBase = Pick<
  ProcedureResponse,
  | 'content'
  | 'selected'
  | 'approvers'
  | 'source_snapshot'
  | 'handoff'
  | 'review_pool'
  | 'accountable_owner'
>;

type Props = {
  owner: LeanOwner;
  link: ProcedureLink;
  base?: ProcedureBase;
  translate?: boolean;
  request?: { title: string; station: string; request_id: string; site?: string | null };
  close: () => void;
  saved: (id: string, revision: string) => void;
};

function StepFields({
  value,
  language,
  change,
  warningRequired = false,
}: {
  value: StepText;
  language: string;
  change: (step: Partial<StepText>) => void;
  warningRequired?: boolean;
}) {
  const t = useUiText();
  return (
    <div className="lean-stack tight">
      <label>
        {t('Step title')}
        <input
          data-draft-field="step-title"
          maxLength={96}
          required
          value={value.title}
          placeholder={t('Inspect the clip')}
          onChange={(e) => change({ title: e.target.value })}
        />
      </label>
      <label>
        {t('Warning')}
        {!warningRequired && ' ' + t('(optional)')}
        <input
          data-draft-field="warning"
          maxLength={1200}
          required={warningRequired}
          value={value.warning ?? ''}
          onChange={(e) => change({ warning: e.target.value || null })}
        />
      </label>
      <FormattedField
        data-draft-field="instruction"
        label={t('Instruction')}
        rows={3}
        value={value.instruction}
        marks={value.instruction_marks}
        placeholder={t('Turn the clip until the blue line faces you.')}
        change={(instruction, marks) =>
          change({ instruction, instruction_marks: marks.length ? marks : undefined })
        }
      />
      <DictateInstruction
        key={language}
        language={language}
        value={value.instruction}
        change={(instruction) =>
          change({ instruction, instruction_marks: value.instruction_marks })
        }
      />
      <FormattedField
        data-draft-field="expected"
        label={t('Expected result')}
        rows={2}
        value={value.expected}
        marks={value.expected_marks}
        placeholder={t('The line meets the edge of the slot.')}
        change={(expected, marks) =>
          change({ expected, expected_marks: marks.length ? marks : undefined })
        }
      />
    </div>
  );
}

function CheckFields({
  check,
  change,
  critical,
}: {
  check?: ProcedureCheck | null;
  critical?: boolean;
  change: (value: ProcedureCheck | null) => void;
}) {
  const t = useUiText();
  return (
    <div className="lean-fields">
      <label>
        {t('Required check')}
        <select
          data-draft-field="check"
          value={check?.kind ?? 'none'}
          onChange={(e) => {
            const kind = e.target.value;
            change(
              kind === 'none'
                ? null
                : kind === 'measure'
                  ? { kind, minimum: '', maximum: '', unit: '' }
                  : kind === 'choice'
                    ? { kind, options: ['', ''] }
                    : { kind: kind as 'pass' | 'text' | 'confirm' },
            );
          }}
        >
          {!critical && <option value="none">{t('No entry')}</option>}
          <option value="pass">{t('Pass or fail')}</option>
          <option value="measure">{t('Measurement')}</option>
          {!critical && (
            <>
              <option value="text">{t('Written result')}</option>
              <option value="choice">{t('Choose from a list')}</option>
              <option value="confirm">{t('Tick to confirm')}</option>
            </>
          )}
        </select>
      </label>
      {check?.kind === 'choice' && (
        <label className="lean-span">
          {t('Choices · one per line')}
          <textarea
            data-draft-field="choices"
            rows={3}
            placeholder={t('Blue') + '\n' + t('Amber')}
            value={check.options?.join('\n') ?? ''}
            onChange={(e) => change({ ...check, options: e.target.value.split('\n') })}
          />
          <small>
            {t('Add 2 to 12 options. Use a pass or fail check when a result can stop work.')}
          </small>
        </label>
      )}
      {check?.kind === 'measure' && (
        <>
          <label>
            {t('Minimum')}
            <input
              data-draft-field="minimum"
              inputMode="decimal"
              required
              value={check.minimum ?? ''}
              onChange={(e) => change({ ...check, minimum: e.target.value })}
            />
          </label>
          <label>
            {t('Maximum')}
            <input
              data-draft-field="maximum"
              inputMode="decimal"
              required
              value={check.maximum ?? ''}
              onChange={(e) => change({ ...check, maximum: e.target.value })}
            />
          </label>
          <label>
            {t('Unit')}
            <input
              data-draft-field="unit"
              required
              maxLength={12}
              value={check.unit ?? ''}
              onChange={(e) => change({ ...check, unit: e.target.value })}
            />
          </label>
        </>
      )}
    </div>
  );
}

export default function ProcedureEditor(props: Props) {
  return (
    <OfflineWriting owner={props.owner}>
      <StartEditor {...props} />
    </OfflineWriting>
  );
}
function StartEditor(props: Props) {
  if (props.base) return <EditProcedure {...props} brand={null} />;
  return (
    <BrandStart owner={props.owner} close={props.close}>
      {(brand) => <EditProcedure {...props} brand={brand} />}
    </BrandStart>
  );
}

function EditProcedure({
  owner,
  link,
  base,
  translate,
  close,
  saved,
  request,
  brand,
}: Props & { brand: SopBrand | null }) {
  const t = useUiText();
  const scope = [
    base?.content.procedure_id,
    base?.selected.revision,
    base?.selected.status,
    request?.request_id,
  ];
  const [entered, setDraft, discardDraft, restored] = useLeanDraft<ProcedureContent>(
    ['edit', ...scope],
    () =>
      base
        ? { ...base.content, revision_note: '' }
        : request
          ? {
              ...applyBrand(newProcedure(link), brand),
              title: request.title,
              station: request.station,
              ...(request.site ? { folder: request.site } : {}),
            }
          : applyBrand(newProcedure(link), brand),
  );
  const available = useLeanData(owner, lean.sopReviewers, {}, !base && owner.supervise);
  const [manualId, setManualId] = useState(false);
  const number = useLeanTask();
  const code = nextId(available.data?.next_code, !!base || manualId, entered.procedure_id);
  const draft = useMemo(
    () => (code === entered.procedure_id ? entered : { ...entered, procedure_id: code }),
    [code, entered],
  );
  const [stepAt, setStepAt, discardStep] = useLeanDraft(['sop-step', ...scope], 0);
  const [files, setFiles, discardFiles] = useLeanDraft<SopFiles>(['sop-files', ...scope], {});
  const currentMedia = useRef({ draft, files });
  useLayoutEffect(() => {
    currentMedia.current = { draft, files };
  }, [draft, files]);
  const [approvers, setApprovers, discardApprovers] = useLeanDraft<string[]>(
    ['sop-signers', ...scope],
    () => (base?.review_pool ? [] : (base?.approvers?.map((p) => p.sid) ?? [])),
  );
  const [ownership, chooseOwner, discardOwner] = useLeanDraft<SopOwnerChange | null>(
    ['sop-owner', ...scope],
    null,
  );
  const [team, setTeam, discardTeam] = useLeanDraft(['sop-team', ...scope], () =>
    handoffFrom(base?.handoff, base?.selected.status),
  );
  const [progress, setProgress] = useState('');
  const saveSection = useRef<HTMLElement>(null);
  const editor = useRef<HTMLFormElement>(null);
  const sourceLanguage = useRef<HTMLInputElement>(null);
  const translationLanguage = useRef<HTMLInputElement>(null);
  const stepPanel = useRef<HTMLDivElement>(null);
  const [tags, setTags, discardTags] = useLeanDraft(
    ['sop-tags', ...scope],
    draft.tags?.join(', ') ?? '',
  );
  const reviewRoute = useApprovalRoute(
    owner,
    leanCode(draft.procedure_id),
    draft.folder,
    tags,
    approvers,
    draft.signoffs ?? 1,
    base?.review_pool,
  );
  const [local, setLocal, discardLanguage] = useLeanDraft(
    ['editing-language', ...scope],
    translate && draft.translations?.length ? 0 : -1,
  );
  const languagePanel = useRef<HTMLDivElement>(null);
  const addLanguage = useRef<HTMLButtonElement>(null);
  const view = useLeanData(
    owner,
    lean.procedure,
    { procedure_id: base?.content.procedure_id ?? '', revision: base?.selected.revision },
    !!base,
  );
  const sites = base ? view.data?.sites : available.data?.sites;
  const currentSite = sites?.find((name) => siteRoot(name) === siteRoot(draft.folder));
  const moved = !!sites && !!base && siteRoot(base.content.folder) !== siteRoot(draft.folder);
  const siteProblem = moved
    ? t('To transfer an approval, open it and choose Copy to another site.')
    : sites && !base && !currentSite
      ? t('Choose a site and keep its name at the start of the folder.')
      : '';
  const blocked =
    !!base &&
    (!view.data ||
      view.data.latest.procedure_id !== base.content.procedure_id ||
      view.data.latest.revision !== base.selected.revision ||
      view.data.latest.status !== base.selected.status);
  useLayoutEffect(() => {
    if (!translate || blocked) return;
    const frame = requestAnimationFrame(() => {
      const field = translationLanguage.current ?? addLanguage.current;
      field?.focus({ preventScroll: true });
      languagePanel.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [translate, blocked]);
  function discard() {
    discardDraft();
    discardLanguage();
    discardStep();
    discardFiles();
    discardApprovers();
    discardOwner();
    discardTeam();
    discardTags();
  }
  const [reading, setReading] = useState(false);
  const readWord = useMemo(() => procedureWord(owner.context), [owner.context]);
  const [error, setError] = useState<string | { handoff: UiKey } | DraftFinding>('');
  const correction = typeof error === 'object' && 'target' in error ? error : undefined;
  const task = useLeanTask();
  const translations = draft.translations ?? [];
  const selected = translations[local];
  const languages = draftLanguages(
    draft.language,
    translations.map((item) => item.language),
    t,
  );
  function update(fields: Partial<typeof draft>) {
    setError('');
    setDraft((current) => ({ ...current, procedure_id: current.procedure_id || code, ...fields }));
  }
  function editStep(index: number, fields: Partial<ProcedureStep>) {
    setDraft((current) =>
      editSourceStep({ ...current, procedure_id: current.procedure_id || code }, index, fields),
    );
    setError('');
  }
  function editTranslation(fields: Partial<ProcedureTranslation>) {
    update({
      translations: translations.map((item, n) => (local === n ? { ...item, ...fields } : item)),
    });
  }
  const review = useSaveTranslations(
    owner,
    draft,
    base?.content,
    blocked || reading || task.busy,
    (next) => {
      update(next);
      requestAnimationFrame(() => saveSection.current?.scrollIntoView({ block: 'end' }));
    },
  );
  function focusStep(at: number) {
    setStepAt(at);
    requestAnimationFrame(() => stepPanel.current?.scrollIntoView({ block: 'nearest' }));
  }
  function focusField({ language, field }: DraftTarget) {
    requestAnimationFrame(() => {
      if (!owner.valid() || !editor.current?.getClientRects().length) return;
      const control =
        field === 'language'
          ? (language === -1 ? sourceLanguage : translationLanguage).current
          : editor.current?.querySelector<HTMLElement>('[data-draft-field="' + field + '"]');
      control?.focus({ preventScroll: true });
      control?.scrollIntoView({ block: 'center' });
    });
  }
  function editFinding(target: DraftTarget) {
    if (target.language != null || target.step != null) setLocal(target.language ?? -1);
    if (target.step != null) setStepAt(target.step);
    focusField(target);
  }
  function acceptSteps(content: ProcedureContent, at: number) {
    if (!owner.valid() || blocked || reading || task.busy) return;
    update(content);
    setLocal(-1);
    focusStep(at);
  }
  async function addMedia(items: SopAttachment[], signal: AbortSignal, step?: number) {
    const { content, at } = await planGallery(draft, items, step);
    signal.throwIfAborted();
    if (!owner.valid() || blocked || task.busy)
      throw Error(t('Reopen the draft before adding files.'));
    setFiles((prev) => addFiles(prev, items));
    update(content);
    if (step == null) focusStep(at);
  }
  async function replaceMedia(
    step: number,
    index: number,
    sha256: string,
    item: SopAttachment,
    signal: AbortSignal,
  ) {
    const next = await replaceStaged(draft, files, { step, index, sha256 }, item);
    signal.throwIfAborted();
    if (
      !owner.valid() ||
      blocked ||
      task.busy ||
      currentMedia.current.draft !== draft ||
      currentMedia.current.files !== files
    )
      throw Error(t('Reopen the draft before adding files.'));
    setFiles(next.files);
    update(next.content);
  }
  function append(at = draft.steps.length, copy?: number) {
    const next = insertStep(draft, at, copy);
    if (next === draft) return;
    update(next);
    editFinding({ step: at, field: 'step-title' });
  }
  function move(from: number, to: number) {
    if (to === -1 && draft.steps.length === 1) return;
    const next = moveStep(draft, from, to);
    if (next === draft) return;
    update(next);
    if (to === -1) editFinding({ step: Math.max(0, from - 1), field: 'step-title' });
    else focusStep(to);
  }
  function submit() {
    if (
      blocked ||
      reading ||
      task.busy ||
      number.busy ||
      siteProblem ||
      !owner.supervise ||
      !owner.valid()
    )
      return;
    const invalid = languages.findIndex((item) => item.problem);
    if (invalid >= 0) {
      const label = invalid === 0 ? t('Source language') : t('Translation') + ' ' + invalid;
      setError(label + ' · ' + languages[invalid].problem);
      editFinding({ language: invalid - 1, field: 'language' });
      return;
    }
    const content = {
      ...draft,
      procedure_id: leanCode(draft.procedure_id),
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    };
    const handoff = sendHandoff(team, approvers.length, !!base?.handoff);
    const issue = contentIssue(content, t);
    // Check the source first. A blank translation can start the opt-in review,
    // but only the normal full validation below may dispatch a save.
    if ((!issue || (issue.translation ?? -1) >= 0) && review.intercept()) return;
    const handoffError = handoffProblem(team, reviewRoute.names);
    const responsible = ownership ? ownership.sid : base?.accountable_owner?.sid;
    const problem =
      issue?.message ??
      handoffError ??
      (reviewRoute.problem ||
        (reviewRoute.waiting ? t('Wait for the current approval rules.') : null)) ??
      (responsible && !reviewRoute.names.has(responsible)
        ? t('Choose a current Procedures supervisor with access to this work, or clear the owner.')
        : null) ??
      (approvers.length &&
      (!approvers.every(Boolean) || new Set(approvers).size !== content.signoffs)
        ? t('Choose a different supervisor for each signature.')
        : null);
    if (problem) {
      const finding = issue && correctionFor(content, issue, t);
      if (finding) {
        setError(finding);
        editFinding(finding.target);
        return;
      }
      setError(!issue && handoffError ? { handoff: handoffError } : problem);
      if (issue?.step !== undefined) setStepAt(issue.step);
      if (issue?.translation !== undefined) setLocal(issue.translation);
      saveSection.current?.scrollIntoView({ block: 'end' });
      return;
    }
    void task.run(
      async (signal) => {
        try {
          const prepared = await prepareInstruction(owner, content, files, signal, setProgress, t);
          return await lean.saveProcedure(
            owner,
            {
              content: prepared,
              ...(ownership ? { accountable_owner: ownership } : {}),
              ...(handoff ? { handoff } : {}),
              ...(approvers.length ? { approvers } : {}),
              ...(reviewRoute.poolPreview ? { pool_preview: reviewRoute.poolPreview } : {}),
              expected_revision: base?.selected.revision ?? '0',
              expected_status: base?.selected.status ?? null,
              ...(owner.documents && base?.source_snapshot
                ? { expected_source_snapshot: base.source_snapshot }
                : {}),
            },
            signal,
            discard,
          );
        } finally {
          if (!signal.aborted) setProgress('');
        }
      },
      (receipt) => {
        discard();
        saved(content.procedure_id, receipt.revision);
      },
    );
  }
  return (
    <>
      <LeanHeading
        title={base ? t('Revise') + ' ' + base.content.procedure_id : t('New procedure')}
        back={close}
      >
        <button
          type="button"
          disabled={task.busy || reading}
          onClick={() => editFinding({ step: stepAt, field: 'step-title' })}
        >
          {t('Edit step')} {stepAt + 1}
        </button>
        <DraftCheck
          draft={draft}
          previous={view.data}
          disabled={blocked || task.busy || reading}
          edit={editFinding}
        />
        <button
          type="button"
          disabled={task.busy || reading}
          onClick={() => focusField({ field: 'note' })}
        >
          {t('Go to approval')}
        </button>
        <SopColorButton />
      </LeanHeading>
      {review.dialog && <SaveDialog {...review.dialog} />}
      <form
        ref={editor}
        noValidate
        className="lean-body lean-stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {restored && (
          <p className="lean-note" role="status">
            {t(
              'Unsaved instruction restored. Review it before saving. Cancel discards these changes.',
            )}
          </p>
        )}
        {base && !view.data ? (
          <LeanLoading {...view} />
        ) : (
          blocked && (
            <LeanProblem
              message={t(
                'The instruction or its review status changed. Go back and review the latest revision before saving.',
              )}
            />
          )
        )}
        <fieldset className="lean-stack" disabled={task.busy || reading}>
          {!base && owner.supervise && available.data && <StaffDraft view={available.data} />}
          <section className="lean-panel lean-stack">
            <div className="lean-line">
              <h3>{t('Instruction and use')}</h3>
              <div className="lean-actions">
                {local < 0 && (
                  <StepLayouts
                    draft={draft}
                    disabled={blocked || task.busy || reading}
                    apply={acceptSteps}
                  />
                )}
                <ProcedureImport
                  draft={draft}
                  readWord={readWord}
                  disabled={blocked}
                  apply={acceptSteps}
                />
                {local < 0 && (
                  <>
                    <ProcedureWriting
                      draft={draft}
                      files={files}
                      active={stepAt}
                      apply={acceptSteps}
                      disabled={blocked}
                    />
                    <StepsFromVideo
                      owner={owner}
                      draft={draft}
                      disabled={blocked || task.busy || reading}
                      apply={(next, at, items) => {
                        if (!owner.valid() || blocked || task.busy || reading)
                          throw Error(t('Reopen the draft before adding steps.'));
                        setFiles((prev) => addFiles(prev, items));
                        acceptSteps(next, at);
                      }}
                    />
                    <PhoneCapture
                      owner={owner}
                      draft={draft}
                      stepAt={stepAt}
                      source={{
                        revision: base?.selected.revision ?? '0',
                        status: base?.selected.status ?? null,
                        binding: JSON.stringify([tags, approvers, team, request?.request_id]),
                      }}
                      disabled={
                        blocked || task.busy || reading || !!siteProblem || !!languages[0].problem
                      }
                      apply={({ content, items, at }) => {
                        if (!owner.valid() || blocked || task.busy || reading || siteProblem)
                          throw Error(t('Reopen the draft before adding steps.'));
                        setFiles((prev) => addFiles(prev, items));
                        acceptSteps(content, at);
                      }}
                    />
                  </>
                )}
              </div>
            </div>
            {correction &&
              correction.target.step == null &&
              correction.target.language == null &&
              correction.target.field !== 'note' && <LeanProblem message={correction.message} />}
            <div className="lean-fields">
              <div className="sop-find-field">
                <label>
                  {t('Procedure ID')}
                  <input
                    data-draft-field="id"
                    disabled={!!base || number.busy}
                    required
                    maxLength={31}
                    title={t(leanIdHint)}
                    placeholder="INS-10"
                    value={draft.procedure_id}
                    onFocus={() => {
                      if (!draft.procedure_id) setManualId(true);
                    }}
                    onChange={(e) => {
                      setManualId(true);
                      update({ procedure_id: e.target.value.toUpperCase() });
                    }}
                  />
                </label>
                {!base && (available.data?.next_code || available.error) && (
                  <button
                    className="sop-find-button"
                    type="button"
                    title={t('Use next procedure ID')}
                    aria-label={t('Use next procedure ID')}
                    disabled={number.busy}
                    onClick={() =>
                      void number.run(
                        async (signal) => {
                          const fresh = await lean.sopReviewers(owner, {}, signal);
                          const id = nextId(fresh.next_code, false, '');
                          if (!id)
                            throw new Error(
                              t('A number is unavailable. Enter a unique procedure ID.'),
                            );
                          return id;
                        },
                        (id) => {
                          setManualId(true);
                          update({ procedure_id: id });
                        },
                      )
                    }
                  >
                    <RefreshCw size={16} aria-hidden />
                  </button>
                )}
                {number.error && <small role="alert">{number.error}</small>}
              </div>
              <label>
                {t('Title')}
                <input
                  data-draft-field="title"
                  required
                  maxLength={96}
                  value={draft.title}
                  placeholder={t('Check clip spacing')}
                  onChange={(e) => update({ title: e.target.value })}
                />
              </label>
              <FindChoice
                owner={owner}
                field="station"
                value={draft.station}
                site={currentSite}
                onPick={(row) => update({ station: row.value })}
              >
                <label>
                  {t('Station')}
                  <input
                    data-draft-field="station"
                    required
                    maxLength={96}
                    value={draft.station}
                    placeholder={t('Inspection bench')}
                    onChange={(e) => update({ station: e.target.value })}
                  />
                </label>
              </FindChoice>
              <LanguagePicker
                kind="source"
                field={languages[0]}
                inputRef={sourceLanguage}
                change={(language) => update({ language })}
              />
              <PartField
                draft={draft}
                owner={owner}
                site={currentSite}
                change={update}
                fill={(part, row) =>
                  setDraft((current) => {
                    if (
                      current.part_number !== part ||
                      current.operation?.trim() ||
                      siteRoot(current.folder) !== siteRoot(draft.folder)
                    )
                      return current;
                    const fields = pickOperation(row, current);
                    return fields ? { ...current, ...fields } : current;
                  })
                }
              />
              <FindChoice
                owner={owner}
                field="operation"
                value={draft.operation ?? ''}
                part={draft.part_number}
                site={currentSite}
                onPick={(row) => {
                  if (row.source === 'settings') return;
                  const fields = pickOperation(row, draft);
                  if (fields) update(fields);
                }}
              >
                <label>
                  {t('Operation (optional)')}
                  <input
                    maxLength={256}
                    value={draft.operation ?? ''}
                    onChange={(e) => update({ operation: e.target.value || null })}
                  />
                </label>
              </FindChoice>
              <label>
                {t('BOM occurrence (optional)')}
                <input
                  maxLength={96}
                  value={draft.occurrence ?? ''}
                  onChange={(e) => update({ occurrence: e.target.value || null })}
                />
              </label>
              {sites && (
                <label>
                  {t('Site')}
                  <select
                    value={currentSite ?? ''}
                    disabled={!!base}
                    onChange={(e) => update({ folder: e.target.value || null })}
                  >
                    <option value="" disabled>
                      {base ? t('Central only') : t('Choose a site')}
                    </option>
                    {sites.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <FindChoice
                owner={owner}
                field="folder"
                value={draft.folder ?? ''}
                site={currentSite}
                onPick={(row) => update({ folder: row.value })}
              >
                <label>
                  {sites ? t('Folder including site') : t('Folder (optional)')}
                  <input
                    maxLength={96}
                    placeholder={
                      sites
                        ? (currentSite ?? sites[0] ?? t('North')) + ' / ' + t('Inspection')
                        : t('Inspection')
                    }
                    value={draft.folder ?? ''}
                    onChange={(e) => update({ folder: e.target.value || null })}
                  />
                </label>
              </FindChoice>
              {sites && (
                <small>
                  {t(
                    'Keep the site name first. Add a slash and a subfolder for a team or station.',
                  )}
                </small>
              )}
              {siteProblem && <small className="lean-caution">{siteProblem}</small>}
              <SharedTagField
                label={
                  reviewRoute.plan?.missing_tag
                    ? t('Tags (required)')
                    : tags.trim()
                      ? t('Tags (separate with commas)')
                      : t('Tags (optional)')
                }
                maxLength={780}
                placeholder={t('Clips, Bay 4')}
                value={tags}
                change={(value) => {
                  setTags(value);
                  update({
                    tags: value
                      .split(',')
                      .map((t) => t.trim())
                      .filter(Boolean),
                  });
                }}
              />
              <RestrictedTags
                values={tags.split(',')}
                choices={reviewRoute.restrictedTags}
                change={(selected) => {
                  setTags(selected.join(', '));
                  update({ tags: selected });
                }}
              />
            </div>
            <small>
              {t(
                'These references help identify the intended operation. Saving leaves the BOM, routing and production packets unchanged.',
              )}
            </small>
          </section>
          <div className="lean-actions" ref={languagePanel}>
            <button type="button" aria-pressed={local < 0} onClick={() => setLocal(-1)}>
              {t('Source ·')} {languageOption(draft.language).name}
            </button>
            {translations.map((item, index) => (
              <button
                key={index}
                type="button"
                aria-pressed={local === index}
                onClick={() => setLocal(index)}
              >
                {languages[index + 1].problem
                  ? t('Translation') + ' ' + (index + 1) + ' · ' + t('Check language')
                  : languageOption(item.language).name}
              </button>
            ))}
            <button
              type="button"
              ref={addLanguage}
              disabled={translations.length >= 8}
              onClick={() => {
                update({
                  translations: [
                    ...translations,
                    {
                      title: '',
                      language: '',
                      steps: draft.steps.map((step) => alignTranslation({}, step)),
                    },
                  ],
                });
                setLocal(translations.length);
                focusField({ language: translations.length, field: 'language' });
              }}
            >
              <Plus size={16} />
              {t('Add language')}
            </button>
          </div>
          <TranslationSettings draft={draft} change={(translations) => update({ translations })} />
          {selected ? (
            <section className="lean-panel lean-stack">
              <div className="lean-line">
                <LanguagePicker
                  key={local}
                  kind="translation"
                  field={languages[local + 1]}
                  inputRef={translationLanguage}
                  change={(language) => editTranslation({ language })}
                />
                <Removal
                  key={'remove-' + local}
                  item={selected}
                  label={t('Remove this translation')}
                  confirm={
                    t('Remove') +
                    ' · ' +
                    (languageOption(selected.language).name || t('Translation') + ' ' + (local + 1))
                  }
                  cancel={t('Cancel') + ' · ' + t('Translation')}
                  empty={!hasTranslationText(selected)}
                  remove={() => {
                    update({ translations: translations.filter((_, n) => n !== local) });
                    setLocal(-1);
                    requestAnimationFrame(() => addLanguage.current?.focus());
                  }}
                />
              </div>
              {correction?.target.language === local && (
                <LeanProblem message={correction.location + ' · ' + correction.message} />
              )}
              <SopTranslationTools
                key={local}
                owner={owner}
                original={base?.content}
                setReading={setReading}
                draft={draft}
                local={selected}
                apply={editTranslation}
              />
            </section>
          ) : (
            <>
              <div className="sop-edit-layout" ref={stepPanel}>
                <StepOutline
                  draft={draft}
                  active={stepAt}
                  choose={focusStep}
                  move={move}
                  copy={() => append(stepAt + 1, stepAt)}
                  insert={() => append(stepAt + 1)}
                />
                {draft.steps.map((step, index) =>
                  index !== stepAt ? null : (
                    <section
                      className="lean-panel lean-stack"
                      key={index}
                      aria-label={t('Step') + ' ' + (index + 1)}
                    >
                      <div className="lean-line">
                        <h3>
                          {t('Step')} {index + 1}
                        </h3>
                        <div className="lean-actions">
                          <button
                            type="button"
                            aria-label={formatUi(t('Move step {step} up'), { step: index + 1 })}
                            disabled={!index}
                            onClick={() => move(index, index - 1)}
                          >
                            <ArrowUp size={16} />
                          </button>
                          <button
                            type="button"
                            aria-label={formatUi(t('Move step {step} down'), { step: index + 1 })}
                            disabled={index === draft.steps.length - 1}
                            onClick={() => move(index, index + 1)}
                          >
                            <ArrowDown size={16} />
                          </button>
                          <Removal
                            item={step}
                            disabled={draft.steps.length === 1}
                            label={t('Remove step')}
                            confirm={t('Remove step and translations')}
                            cancel={t('Keep step')}
                            remove={() => move(index, -1)}
                          />
                        </div>
                      </div>
                      {correction?.target.step === index && (
                        <LeanProblem message={correction.location + ' · ' + correction.message} />
                      )}
                      <div className="sop-edit-columns">
                        <div className="lean-stack">
                          <StepFields
                            language={draft.language}
                            value={step}
                            change={(fields) => editStep(index, fields)}
                          />
                          <StepDetails step={step} change={(fields) => editStep(index, fields)} />
                          {view.data?.source_review_required ? (
                            <small className="lean-caution">
                              {t(
                                'References are protected. Keep the original steps intact or ask a reviewer with Documents access to edit them.',
                              )}
                            </small>
                          ) : (
                            owner.documents && (
                              <InstructionSourcePicker
                                key={index}
                                owner={owner}
                                allowManual={draft.steps.length === 1}
                                source={step.document_source}
                                status={savedSourceStatus(view.data, step.document_source)}
                                choose={(document_source) => editStep(index, { document_source })}
                              />
                            )
                          )}
                          <LinkPicker
                            owner={owner}
                            site={currentSite}
                            id={leanCode(draft.procedure_id)}
                            current={step.link}
                            choose={(link) => editStep(index, { link })}
                          />
                        </div>
                        <div className="lean-stack">
                          <StepMedia
                            owner={owner}
                            link={base?.selected}
                            step={step}
                            change={(fields) => editStep(index, fields)}
                            files={files}
                            disabled={blocked}
                            attach={(items, signal) => addMedia(items, signal, index)}
                            replace={(slot, hash, item, signal) =>
                              replaceMedia(index, slot, hash, item, signal)
                            }
                            reading={setReading}
                          />
                          <label className="lean-check">
                            <input
                              type="checkbox"
                              checked={!!step.critical}
                              onChange={(e) =>
                                editStep(index, {
                                  critical: e.target.checked,
                                  check:
                                    e.target.checked && step.check?.kind !== 'measure'
                                      ? { kind: 'pass' }
                                      : step.check,
                                })
                              }
                            />
                            {t('Critical step · require a pass or measurement')}
                          </label>
                          <CheckFields
                            critical={step.critical}
                            check={step.check}
                            change={(check) =>
                              editStep(index, {
                                check,
                                require_photo: !!check && step.require_photo,
                              })
                            }
                          />
                          {step.check && (
                            <label className="lean-check">
                              <input
                                type="checkbox"
                                checked={!!step.require_photo}
                                onChange={(e) =>
                                  editStep(index, { require_photo: e.target.checked })
                                }
                              />{' '}
                              {t('Require a photo of the result')}
                            </label>
                          )}
                        </div>
                      </div>
                    </section>
                  ),
                )}
              </div>
              <div className="lean-actions">
                <button type="button" disabled={draft.steps.length >= 40} onClick={() => append()}>
                  <Plus size={16} />
                  {t('Add step')}
                </button>
                {stepAt + 1 < draft.steps.length && (
                  <button
                    type="button"
                    onClick={() => editFinding({ step: stepAt + 1, field: 'step-title' })}
                  >
                    {t('Edit next step')}
                  </button>
                )}
              </div>
              <details className="lean-panel">
                <summary>{t('Create steps from photos or videos')}</summary>
                <FilePicker
                  batch
                  limit={room(draft).available}
                  reading={setReading}
                  attach={addMedia}
                />
              </details>
            </>
          )}
          <CatalogPicture
            draft={draft}
            owner={owner}
            link={base?.selected}
            files={files}
            change={(thumbnail_sha256) => update({ thumbnail_sha256 })}
          />
          <details className="lean-panel">
            <summary>{t('Print settings for this revision')}</summary>
            <ApplyCompanyMark
              owner={owner}
              brand={draft.paper?.brand ?? null}
              apply={(mark) => update({ paper: applyBrand(draft, mark).paper })}
            />
            <SopPaperSettings
              draft={draft}
              reading={setReading}
              readWord={readWord}
              paper={draft.paper}
              change={(paper) => update({ paper })}
            />
          </details>
          <section className="lean-panel lean-stack" ref={saveSection}>
            <h3>{t('Revision and approval')}</h3>
            <OwnerField
              names={reviewRoute.names}
              current={base?.accountable_owner}
              value={ownership}
              choose={chooseOwner}
            />
            <RouteHint
              view={reviewRoute}
              count={draft.signoffs ?? 1}
              assigned={approvers}
              accept={(signoffs, people) => {
                update({ signoffs });
                setApprovers(people);
                setError('');
              }}
            />
            {correction?.target.field === 'note' && <LeanProblem message={correction.message} />}
            <label>
              {t('What changed?')}
              <textarea
                data-draft-field="note"
                required
                maxLength={1200}
                value={draft.revision_note}
                placeholder={t('First issue for Bench 6, with pictures of a good and a bad fit.')}
                onChange={(e) => update({ revision_note: e.target.value })}
              />
            </label>
            <div className="lean-fields">
              <label>
                {t('Required supervisor reviews')}
                <select
                  value={draft.signoffs ?? 1}
                  onChange={(e) => {
                    const count = e.target.value === '1' ? 1 : 2;
                    update({ signoffs: count });
                    if (approvers.length)
                      setApprovers(Array.from({ length: count }, (_, i) => approvers[i] ?? ''));
                  }}
                >
                  <option value="1">{t('One supervisor')}</option>
                  <option value="2">{t('Two different supervisors')}</option>
                </select>
              </label>
              <label>
                {t('Review by (optional)')}
                <input
                  type="date"
                  min="1900-01-01"
                  value={draft.review_on ?? ''}
                  onChange={(e) => update({ review_on: e.target.value || null })}
                />
              </label>
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={draft.requires_reverification}
                  onChange={(e) => update({ requires_reverification: e.target.checked })}
                />
                {t('Reassess linked skills after approval')}
              </label>
            </div>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={approvers.length > 0}
                onChange={(e) =>
                  setApprovers(e.target.checked ? Array<string>(draft.signoffs ?? 1).fill('') : [])
                }
              />{' '}
              {t('Choose who must sign')}
            </label>
            {approvers.length > 0 && (
              <div className="lean-fields">
                {approvers.map((sid, i) => (
                  <PickSupervisor
                    key={i}
                    owner={owner}
                    site={currentSite}
                    label={t('Reviewer') + ' ' + (i + 1)}
                    value={sid}
                    exclude={approvers.filter((_, n) => i !== n)}
                    change={(sid) =>
                      setApprovers(approvers.map((prev, n) => (i === n ? sid : prev)))
                    }
                  />
                ))}
              </div>
            )}
            <ShareDraft
              value={team}
              change={(next) => {
                if (typeof error === 'object' && 'handoff' in error) setError('');
                setTeam(next);
              }}
              names={reviewRoute.names}
              reviewers={approvers}
            />
            <small>
              {t(
                'Each save starts a fresh review. The current approved version stays available until all reviews are complete.',
              )}
            </small>
            <LeanProblem
              message={
                typeof error === 'string'
                  ? error || task.error
                  : 'handoff' in error
                    ? t(error.handoff)
                    : undefined
              }
            />
            {progress && <p role="status">{progress}</p>}
            <div className="lean-actions">
              <button
                type="submit"
                className="lean-primary"
                disabled={blocked || reviewRoute.waiting || !!reviewRoute.problem || !!siteProblem}
              >
                <Save size={16} />
                {t('Save draft')}
              </button>
              <button
                type="button"
                onClick={() => {
                  discard();
                  close();
                }}
              >
                {t('Cancel')}
              </button>
            </div>
          </section>
        </fieldset>
      </form>
    </>
  );
}
