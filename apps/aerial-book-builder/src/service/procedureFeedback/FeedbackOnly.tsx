import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { SopLink } from '../generated/types.gen';
import { instructionLabels } from '../instructionLabels';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { languageOption, readingCopy } from '../procedureLanguage/languageChoice';
import { displayedProcedure } from '../procedureWork';
import { SopColorButton } from '../SopColors';
import { RevisionFeedback } from './MyFeedback';
import { readSheet, type ApprovedSheet } from './service';
import { acceptsFeedback, feedbackOff } from './policy';

function sheetNotice(language: string, printed: string, current: string) {
  const earlier = printed !== current;
  switch (language.split('-')[0]) {
    case 'es':
      return earlier
        ? 'Hoja anterior. La revisión ' +
            current +
            ' está vigente. Su comentario quedará en la revisión ' +
            printed +
            '. No use esta hoja para trabajar.'
        : 'Solo comentarios. Este formulario no inicia ningún trabajo ni registra resultados.';
    case 'fr':
      return earlier
        ? 'Ancienne feuille. La révision ' +
            current +
            ' est en vigueur. Votre commentaire concerne la révision ' +
            printed +
            '. N’utilisez pas cette feuille pour travailler.'
        : 'Commentaires uniquement. Ce formulaire ne démarre aucun travail et n’enregistre aucun résultat.';
    default:
      return earlier
        ? 'Earlier sheet. Revision ' +
            current +
            ' is current. Your feedback stays with revision ' +
            printed +
            '. Do not use this sheet to perform work.'
        : 'This form only sends feedback. It cannot start work, acknowledge reading or record checks.';
  }
}

export function FeedbackForm({
  owner,
  detail,
  reload,
}: {
  owner: LeanOwner;
  detail: ApprovedSheet;
  reload: () => void;
}) {
  const t = useUiText();
  const { selected, content, current } = detail;
  const source = { procedure_id: selected.procedure_id, revision: selected.revision };
  const identity = [source.procedure_id, source.revision];
  const [chosen, choose] = useLeanDraft(['sop-feedback-language', ...identity], content.language);
  const { language, languages } = readingCopy(detail, undefined, chosen);
  const local = displayedProcedure(content, language);
  const labels = instructionLabels(language);
  const [step, select] = useLeanDraft(['sop-feedback-step', ...identity], 0);
  const [note, change, discard] = useLeanDraft(['sop-feedback', ...identity], '');
  const [submitted, confirmed] = useState('');
  const task = useLeanTask();
  const earlier = selected.revision !== current.revision;
  const enabled = acceptsFeedback(detail);
  function send() {
    if (!enabled || !note.trim() || task.busy) return;
    const body = {
      ...source,
      expected_current: current.revision,
      action: 'feedback' as const,
      language,
      step: step || null,
      note: note.trim(),
      answers: [],
    };
    void task.run(
      (signal) => lean.record(owner, body, signal, discard),
      (receipt) => {
        change('');
        confirmed(receipt.reference);
      },
    );
  }
  return (
    <div className="lean-stack">
      <div className="lean-line">
        <div>
          <h3 lang={language} dir="auto">
            {local.title}
          </h3>
          <p>
            {source.procedure_id} · {labels.revision} {source.revision} · {content.station}
          </p>
        </div>
        <button type="button" onClick={reload} disabled={task.busy}>
          <RefreshCw size={16} />
          {t('Refresh sheet')}
        </button>
      </div>
      {!enabled && (
        <p className="lean-note" role="status" lang={labels.locale}>
          {feedbackOff(language)}
        </p>
      )}
      {(enabled || earlier) && (
        <p
          role={earlier ? 'alert' : 'note'}
          className={earlier ? 'lean-caution' : 'lean-note'}
          lang={labels.locale}
        >
          {sheetNotice(language, source.revision, current.revision)}
        </p>
      )}
      {enabled && (
        <form
          className="lean-panel lean-stack"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <fieldset disabled={task.busy} className="lean-stack">
            <div className="lean-fields">
              <label>
                {labels.language}
                <select value={language} onChange={(event) => choose(event.target.value)}>
                  {languages.map((code) => (
                    <option key={code} value={code}>
                      {languageOption(code).label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {labels.for}
                <select value={step} onChange={(event) => select(Number(event.target.value))}>
                  <option value={0}>{labels.whole}</option>
                  {local.steps.map((row, index) => (
                    <option value={index + 1} key={index}>
                      {labels.step} {index + 1} · {row.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              {labels.comment}
              <textarea
                dir="auto"
                required
                value={note}
                rows={4}
                maxLength={1200}
                onChange={(event) => change(event.target.value)}
              />
            </label>
            <div className="lean-actions">
              <button type="submit" className="lean-primary" disabled={!note.trim()}>
                {labels.feedback}
              </button>
            </div>
          </fieldset>
          <LeanProblem message={task.error} />
          {submitted && !note && !task.error && (
            <p role="status" className="lean-confirm">
              {labels.feedbackSaved} · {labels.revision} {source.revision} · {submitted}
            </p>
          )}
        </form>
      )}
      <RevisionFeedback key={submitted} source={source} owner={owner} submitted={submitted} />
    </div>
  );
}

export function FeedbackOnly({
  owner,
  source,
  back,
}: {
  owner: LeanOwner;
  source: SopLink;
  back: () => void;
}) {
  const t = useUiText();
  const view = useLeanData(owner, readSheet, source);
  return (
    <>
      <LeanHeading title={t('Feedback only')} back={back}>
        <SopColorButton />
      </LeanHeading>
      <div className="lean-body sop-feedback">
        {view.data ? (
          <FeedbackForm owner={owner} detail={view.data} reload={view.reload} />
        ) : (
          <LeanLoading {...view} />
        )}
      </div>
    </>
  );
}
