import { useRef, type ReactNode } from 'react';
import { Maximize, X } from 'lucide-react';
import badge from '../assets/UTEM-Badge-Black.svg';
import type {
  LeanPhoto,
  ProcedureResponse,
  ProcedureStep,
  SopLink,
  SopPaper,
} from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { LeanImage, LeanQr } from './LeanShared';
import { instructionLabels } from './instructionLabels';
import { approvalDate, revisionDates } from './revisionDates';
import { pageStyle } from './instructionPaper';
import { feedbackCode } from './procedureFeedback/code';
import { acceptsFeedback } from './procedureFeedback/policy';
import { FormattedText } from './procedureFormatting/FormattedText';
import { displayedProcedure, languageNameIn, operationText } from './procedureWork';
import { Attachment } from './SopMedia';
import { SopCoverSheet } from './SopCoverSheet';
import { changedRevision } from './sopCoverWork';
import { plannedTime, timeLabel } from './sopAuthor';
import type { SopPictures } from './sopFiles';
import './procedures.css';
import './procedureFeedback/paper.css';

function Photo({ photo, paper, language }: { photo: LeanPhoto; paper: boolean; language: string }) {
  const labels = instructionLabels(language);
  const dialog = useRef<HTMLDialogElement>(null);
  if (paper) return <LeanImage photo={photo} />;
  return (
    <>
      <LeanImage photo={photo} />
      <button
        type="button"
        className="sop-zoom"
        aria-label={labels.enlarge + ' ' + photo.alt}
        onClick={() => dialog.current?.showModal()}
      >
        <Maximize size={16} />
      </button>
      <dialog ref={dialog} aria-label={photo.alt} className="sop-enlarged">
        <div className="lean-line">
          <b>{photo.alt}</b>
          <button type="button" aria-label={labels.close} onClick={() => dialog.current?.close()}>
            <X size={18} />
          </button>
        </div>
        <LeanImage photo={photo} />
      </dialog>
    </>
  );
}

type StepProps = {
  step: ProcedureStep;
  index: number;
  language: string;
  paper?: boolean;
  fullImages?: boolean;
  pictures?: SopPictures;
  owner?: LeanOwner;
  source?: SopLink;
  openLink?: (link: SopLink) => void;
  reference?: ReactNode;
  changed?: SopLink[];
};

export function IllustratedStep({
  step,
  index,
  language,
  paper = false,
  fullImages,
  pictures,
  owner,
  source,
  openLink,
  reference,
  changed,
}: StepProps) {
  const check = step.check;
  const labels = instructionLabels(language);
  const media = step.media ?? [];
  const seconds = plannedTime([step], 0);
  const updated = changedRevision(step.link, changed);
  return (
    <section className="sop-step" data-critical={!!step.critical} data-full-images={fullImages}>
      <div className="sop-step-title">
        <span>{index + 1}</span>
        <h3 dir="auto">{step.title}</h3>
        {step.critical && <b className="sop-critical">{labels.critical}</b>}
      </div>
      {(seconds > 0 || !!step.seconds_per_part) && (
        <div className="sop-time">
          {labels.planned} ·{' '}
          {[
            seconds ? timeLabel(seconds) : '',
            step.seconds_per_part ? timeLabel(step.seconds_per_part) + ' / ' + labels.part : '',
          ]
            .filter(Boolean)
            .join(' + ')}
        </div>
      )}
      {step.warning && (
        <div className="sop-warning">
          <b>⚠ {labels.warning}</b>
          <div dir="auto">{step.warning}</div>
        </div>
      )}
      <div className="sop-step-body">
        {(step.photo || media.length > 0) && (
          <div className="sop-gallery">
            {step.photo && (
              <figure data-role={step.photo_role}>
                <div className="sop-media-box">
                  <Photo photo={step.photo} paper={paper} language={language} />
                </div>
                <figcaption dir="auto">
                  {step.photo_role && <b>{labels[step.photo_role]} · </b>}
                  {step.photo.alt}
                </figcaption>
              </figure>
            )}
            {media.map((item, n) => (
              <figure data-role={item.role} key={item.sha256 + ':' + n}>
                <div className="sop-media-box">
                  {paper ? (
                    item.duration_ms ? (
                      <b>
                        {labels.clip} · {Math.ceil(item.duration_ms / 1000)} s
                      </b>
                    ) : pictures?.[item.sha256] ? (
                      <img src={pictures[item.sha256]} alt={item.alt} />
                    ) : null
                  ) : (
                    owner && (
                      <Attachment owner={owner} link={source} media={item} language={language} />
                    )
                  )}
                </div>
                <figcaption dir="auto">
                  <b>{labels[item.role]} · </b>
                  {item.alt}
                </figcaption>
              </figure>
            ))}
          </div>
        )}
        <div className="sop-copy">
          <div dir="auto">
            <FormattedText text={step.instruction} marks={step.instruction_marks} />
          </div>
          {step.fields?.map((field, n) => (
            <div dir="auto" key={n}>
              <b>{field.label}</b>
              <div>
                <FormattedText text={field.text} marks={field.marks} />
              </div>
            </div>
          ))}
          <div className="sop-expected">
            <b>{labels.expected}</b>
            <div dir="auto">
              <FormattedText text={step.expected} marks={step.expected_marks} />
            </div>
          </div>
          {step.link && (paper || !reference) && (
            <div className="sop-crosslink">
              {openLink ? (
                <button type="button" onClick={() => openLink(step.link!)}>
                  {labels.link} · {step.link.procedure_id} · {labels.revision} {step.link.revision}
                </button>
              ) : (
                <b>
                  REV/{step.link.procedure_id}/{step.link.revision} · {labels.revision}{' '}
                  {step.link.revision}
                </b>
              )}
              {updated && (
                <p className="sop-warning">
                  {labels.changed} {labels.revision} {updated.revision}
                </p>
              )}
            </div>
          )}
          {check && (
            <div className="sop-requirement">
              <b>{labels.check} · </b>
              {check.kind === 'pass'
                ? labels.pass + ' / ' + labels.fail
                : check.kind === 'text'
                  ? labels.record
                  : check.kind === 'choice'
                    ? (step.choices ?? check.options)?.join(' / ')
                    : check.kind === 'confirm'
                      ? '☐ ' + labels.confirm
                      : check.minimum + labels.range + check.maximum + ' ' + check.unit}
              {step.require_photo && <div>{labels.photo}</div>}
              {paper && <div className="sop-handwrite">{labels.result} ___________________</div>}
            </div>
          )}
        </div>
      </div>
      {!paper && reference}
    </section>
  );
}

export function ProcedureSheet({
  detail,
  language,
  tracked,
  job,
  operation,
  operationId,
  serial,
  paper,
  pictures,
  openLink,
}: {
  detail: ProcedureResponse;
  language: string;
  tracked?: { copyId: string; location: string };
  job?: string;
  operation?: string;
  operationId?: number;
  serial?: string;
  paper?: SopPaper;
  pictures?: SopPictures;
  openLink?: (link: SopLink) => void;
}) {
  const { selected, content, current } = detail;
  if (selected.status !== 'approved' || selected.procedure_id !== content.procedure_id) return null;
  const local = displayedProcedure(content, language);
  const labels = instructionLabels(language);
  const languageTitle = languageNameIn(language, labels.locale);
  const previous = current && current.revision !== selected.revision;
  const feedback = detail.reader_print !== false && acceptsFeedback(detail) && detail.feedback_grid;
  const layout = paper ?? content.paper;
  const colors = pageStyle(layout);
  // Branding is reviewed content. Batch layout changes may never replace the approved mark.
  const brand = content.paper?.brand;
  const size = layout?.steps_per_page ?? 4;
  const groups = Array.from({ length: Math.ceil(local.steps.length / size) }, (_, n) =>
    local.steps.slice(n * size, (n + 1) * size),
  );
  const jobLabel = job && labels.job + ' ' + job;
  const serialLabel = serial && labels.serial + ' ' + serial;
  const assignment = [
    jobLabel,
    operationText(operation || content.operation, operationId, labels.operation),
    serialLabel,
  ]
    .filter(Boolean)
    .join(' · ');
  // A table header over a quarter of the page height can disappear on continuation
  // pages. Keep the station QR, title and unusually long work descriptions in the body.
  const longAssignment = assignment.length > 160;
  const stamp = (
    <div className="sop-page-stamp">
      <div className="sop-page-identity">
        {!brand && <img src={badge} alt="UTEM" />}
        {brand?.logo && <LeanImage photo={brand.logo} />}
        <div>
          {brand?.name && <bdi className="sop-company">{brand.name}</bdi>}
          <strong>
            {content.procedure_id} · {labels.revision + ' ' + selected.revision} · {labels.approved}{' '}
            · {languageTitle.charAt(0).toLocaleUpperCase(labels.locale) + languageTitle.slice(1)}
          </strong>
          {tracked && (
            <div className="sop-copy-stamp">
              <bdi dir="ltr">{tracked.copyId}</bdi> · <bdi>{tracked.location}</bdi>
            </div>
          )}
          {assignment && (
            <div>
              {longAssignment
                ? [jobLabel, operationId && labels.operation + ' ' + operationId, serialLabel]
                    .filter(Boolean)
                    .join(' · ')
                : assignment}
            </div>
          )}
        </div>
      </div>
      {previous && <div className="sop-warning">{labels.earlier(current.revision)}</div>}
      {detail.held && <div className="sop-warning">{labels.hold}</div>}
      {layout?.watermark && <div className="sop-watermark">{layout.watermark}</div>}
    </div>
  );
  const footer = colors && (
    <tfoot>
      <tr>
        <td>
          <div className="sop-page-footer">
            <bdi>
              {content.procedure_id} · {labels.revision} {selected.revision}
            </bdi>
            {tracked && <bdi dir="ltr">{tracked.copyId}</bdi>}
            <span>
              {labels.approved} · {approvalDate(selected)}
            </span>
          </div>
        </td>
      </tr>
    </tfoot>
  );
  const heading = (
    <div className="sop-sheet-title">
      <div>
        <h2 dir="auto">{local.title}</h2>
        <div>
          {[content.station, content.part_number, content.occurrence].filter(Boolean).join(' · ')}
        </div>
        {longAssignment && <div>{assignment}</div>}
      </div>
      <div className={feedback ? 'sop-sheet-codes' : undefined}>
        <div>
          <LeanQr grid={detail.grid} label={'SOP/' + content.procedure_id} />
          <div>{labels.scan}</div>
        </div>
        {feedback && (
          <div>
            <LeanQr grid={feedback} label={feedbackCode(selected)} />
            <div>{labels.feedback}</div>
            <code dir="ltr">{feedbackCode(selected)}</code>
          </div>
        )}
      </div>
    </div>
  );
  const note = (
    <div className="sop-sheet-note">
      {labels.approved} ·{' '}
      {language !== content.language && selected.revision_note ? (
        <>
          {labels.note} ({languageNameIn(content.language, labels.locale)}) ·{' '}
          <span lang={content.language} dir="auto">
            {selected.revision_note}
          </span>
        </>
      ) : (
        selected.revision_note
      )}
      <div>
        {revisionDates(detail, language)} · {local.steps.length}{' '}
        {local.steps.length === 1 ? labels.step.toLocaleLowerCase(labels.locale) : labels.stepCount}
        {plannedTime(local.steps) > 0 &&
          ' · ' +
            labels.planned +
            ' ' +
            timeLabel(plannedTime(local.steps)) +
            ' / 1 ' +
            labels.part}
      </div>
    </div>
  );
  return (
    <article
      className="sop-sheet"
      lang={language}
      data-copy-id={tracked?.copyId}
      data-orientation={layout?.orientation ?? 'portrait'}
      data-colour={layout?.colour ?? 'navy'}
      data-large={!!layout?.full_images}
      data-bands={colors ? true : undefined}
      style={colors}
    >
      {layout?.cover && (
        <SopCoverSheet
          header={stamp}
          footer={footer}
          note={
            <>
              {heading}
              {note}
            </>
          }
          detail={detail}
          steps={local.steps}
          language={language}
          openLink={openLink}
        />
      )}
      {groups.map((steps, group) => (
        <section key={group} className="sop-leaf">
          <table className="sop-page" role="presentation">
            <thead>
              <tr>
                <td>{stamp}</td>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{heading}</td>
              </tr>
              {!group && !layout?.cover && (
                <tr>
                  <td>{note}</td>
                </tr>
              )}
              {steps.map((step, n) => (
                <tr key={n}>
                  <td>
                    <IllustratedStep
                      step={step}
                      index={group * size + n}
                      language={language}
                      paper
                      pictures={pictures}
                      changed={detail.links_changed}
                    />
                  </td>
                </tr>
              ))}
              {group === groups.length - 1 && (
                <tr>
                  <td className="sop-signatures">
                    <div className="sop-signature">
                      {labels.performed} ____________________ &nbsp; {labels.date} ______________
                      &nbsp; {labels.job} ______________
                    </div>
                    <div className="sop-signature">
                      {labels.exceptions} ____________________________________________________
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
            {footer}
          </table>
        </section>
      ))}
    </article>
  );
}
