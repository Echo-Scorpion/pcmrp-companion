import type { ReactNode } from 'react';
import type { ProcedureResponse, ProcedureStep, SopLink } from './generated/types.gen';
import { instructionLabels } from './instructionLabels';
import { LeanQr } from './LeanShared';
import { approvalDate, utcDay } from './revisionDates';
import { changedRevision, coverEvidence } from './sopCoverWork';
import './sopCover.css';

const prompts = {
  en: {
    author: 'Author',
    unnamed: 'Name unavailable',
    signed: 'Signed by',
    notes: 'Cover notes · Follow the numbered steps.',
    original: 'Cover notes are only available in the original language',
    history: 'Earlier approvals',
    log: 'Revision history',
    more: 'See Procedures for the full history.',
    pinned: 'Linked revision',
    training: 'This revision requires reassessment of linked skills.',
  },
  es: {
    author: 'Autor',
    unnamed: 'Nombre no disponible',
    signed: 'Firmado por',
    notes: 'Notas de portada · Siga los pasos numerados.',
    original: 'Notas de portada disponibles solo en el idioma original',
    history: 'Aprobaciones anteriores',
    log: 'Historial de revisiones',
    more: 'Consulte el historial completo en Procedures.',
    pinned: 'Revisión vinculada',
    training: 'Esta revisión exige reevaluar las competencias vinculadas.',
  },
  fr: {
    author: 'Auteur',
    unnamed: 'Nom indisponible',
    signed: 'Signé par',
    notes: 'Notes de couverture · Suivez les étapes numérotées.',
    original: 'Notes de couverture disponibles uniquement dans la langue d’origine',
    history: 'Approbations antérieures',
    log: 'Historique des révisions',
    more: 'Consultez l’historique complet dans Procedures.',
    pinned: 'Révision associée',
    training: 'Cette révision exige une réévaluation des compétences associées.',
  },
};

function Line({ children, title }: { children: ReactNode; title?: ReactNode }) {
  return (
    <tr>
      <td>
        <div className="sop-cover-line">
          {title && <strong>{title}</strong>}
          <div>{children}</div>
        </div>
      </td>
    </tr>
  );
}

type CoverProps = {
  detail: ProcedureResponse;
  language: string;
  steps: ProcedureStep[];
  header: ReactNode;
  footer?: ReactNode;
  note: ReactNode;
  openLink?: (link: SopLink) => void;
};

export function SopCoverSheet({
  detail,
  language,
  steps,
  header,
  footer,
  note,
  openLink,
}: CoverProps) {
  const { content } = detail;
  const labels = instructionLabels(language);
  const copy =
    labels.locale === 'es' ? prompts.es : labels.locale === 'fr' ? prompts.fr : prompts.en;
  const { author, reviews, past, more, grids } = coverEvidence(detail);
  // A shared batch layout must never carry another procedure's authored words.
  const notes = content.paper?.cover_notes;
  return (
    <section className="sop-cover sop-leaf">
      <table className="sop-page" role="presentation">
        <thead>
          <tr>
            <td>{header}</td>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>{note}</td>
          </tr>
          {author && (
            <Line title={copy.author}>
              <bdi>{detail.author_name || copy.unnamed}</bdi>
            </Line>
          )}
          {reviews.map((item) => (
            <Line key={item.reviewer} title={copy.signed}>
              <bdi>{item.reviewer_name || copy.unnamed}</bdi> · {utcDay(item.reviewed_at)} ·{' '}
              <bdi>{item.note}</bdi>
            </Line>
          ))}
          {content.requires_reverification && <Line>{copy.training}</Line>}
          {notes &&
            (language === notes.language ? (
              <>
                <Line>
                  <b>{copy.notes}</b>
                </Line>
                {notes.sections.map((item) => (
                  <Line key={item.position} title={<bdi>{item.heading}</bdi>}>
                    {item.quote && <b>{labels.step + ' ' + item.quote.step} · </b>}
                    <span className="sop-cover-text" dir="auto">
                      {item.text}
                    </span>
                  </Line>
                ))}
              </>
            ) : (
              <Line>
                {copy.original} ({notes.language}).
              </Line>
            ))}
          {past.map((row) => (
            <Line key={row.revision} title={copy.history}>
              {labels.revision} {row.revision} · {approvalDate(row)} · {row.languages[0]} ·{' '}
              <bdi lang={row.languages[0]}>{row.revision_note}</bdi>
            </Line>
          ))}
          {more && <Line>{copy.more}</Line>}
          {detail.history_grid && (
            <Line>
              <div className="sop-cover-reference">
                <LeanQr grid={detail.history_grid} label={'HISTORY/' + content.procedure_id} />
                <div>
                  {copy.log} · <code dir="ltr">HISTORY/{content.procedure_id}</code>
                </div>
              </div>
            </Line>
          )}
          {steps.map(({ title, link, critical }, index) => {
            const key = link && link.procedure_id + '/' + link.revision;
            const changed = changedRevision(link, detail.links_changed);
            return (
              <Line key={'step-' + index} title={labels.step + ' ' + (index + 1)}>
                <bdi>{title}</bdi>
                {critical && <b> · {labels.critical}</b>}
                {link && key && (
                  <div className="sop-cover-reference">
                    {grids?.[key] && <LeanQr grid={grids[key]} label={'REV/' + key} />}
                    <div>
                      {openLink ? (
                        <button type="button" onClick={() => openLink(link)}>
                          {labels.link} · REV/{key}
                        </button>
                      ) : (
                        <b>
                          {copy.pinned} · REV/{key}
                        </b>
                      )}
                      {changed && (
                        <div className="sop-warning">
                          {labels.changed} {labels.revision} {changed.revision}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Line>
            );
          })}
        </tbody>
        {footer}
      </table>
    </section>
  );
}
