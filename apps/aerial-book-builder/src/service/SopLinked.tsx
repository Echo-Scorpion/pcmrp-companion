import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, RefreshCw } from 'lucide-react';
import type { SopLink } from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { useLeanData } from './leanHooks';
import { LeanLoading } from './LeanShared';
import { languageNameIn } from './procedureWork';
import { instructionLabels } from './instructionLabels';
import { RevisionDetails } from './RevisionDetails';
import { IllustratedStep } from './ProcedureSheet';
import { approvedReading, linkProblem } from './linkedSteps/reading';
import { linkLabels } from './linkedSteps/labels';
import './linkedSteps/linkedSteps.css';

export type ReferenceParent = { source: SopLink; step: number };

type Page = { link: SopLink; requested: string };

type ReaderProps = {
  owner: LeanOwner;
  language: string;
  back: () => void;
};

export function SopLinked({ source, ...props }: ReaderProps & { source: SopLink }) {
  const [trail, follow] = useState<Page[]>([{ link: source, requested: props.language }]);
  return <ReferenceReader {...props} trail={trail} follow={follow} />;
}

export function ReferenceReader({
  owner,
  language,
  back,
  parent,
  inline,
  trail,
  follow,
}: ReaderProps & {
  parent?: ReferenceParent;
  inline?: boolean;
  trail: Page[];
  follow: (pages: Page[]) => void;
}) {
  const { link, requested } = trail[trail.length - 1];
  const ancestors = [
    ...(parent ? [parent.source] : []),
    ...trail.slice(0, -1).map((page) => page.link),
  ];
  const problem = linkProblem(link, ancestors);
  const allowed = !problem && owner.valid();
  // A reference carries no job, operation, serial or answers from the parent.
  const view = useLeanData(
    owner,
    lean.procedure,
    { procedure_id: link.procedure_id, revision: link.revision },
    allowed,
  );
  const detail = allowed ? view.data : undefined;
  const reading = detail && approvedReading(link, detail, requested);
  const labels = instructionLabels(language);
  const words = linkLabels(labels.locale);
  const anchor = useRef<HTMLElement>(null);
  function navigate(pages: Page[]) {
    // A return from a denied or cyclic link must verify access again before
    // showing any previously loaded wording or media.
    view.reload();
    follow(pages);
  }
  useLayoutEffect(() => {
    const node = anchor.current;
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'nearest' });
  }, [link]);

  const controls = (
    <div className="lean-actions">
      <button type="button" onClick={back}>
        <ChevronLeft size={16} aria-hidden /> {labels.back}
      </button>
      {trail.slice(0, -1).map(({ link: item }, index) => (
        <button
          type="button"
          key={item.procedure_id + '/' + item.revision}
          onClick={() => navigate(trail.slice(0, index + 1))}
        >
          {item.procedure_id} · {labels.revision} {item.revision}
        </button>
      ))}
    </div>
  );

  return (
    <section
      className="sop-reference lean-stack"
      aria-label={words.reference + ' · ' + link.procedure_id}
      tabIndex={-1}
      ref={anchor}
      lang={labels.locale}
    >
      <div className="lean-stack tight">
        <div className="lean-line">
          <strong>
            {words.reference} · {link.procedure_id} · {labels.revision} {link.revision}
          </strong>
          {allowed && (view.error || detail) && (
            <button
              type="button"
              className="lean-link"
              onClick={() => {
                anchor.current?.focus({ preventScroll: true });
                view.reload();
              }}
            >
              <RefreshCw size={15} aria-hidden />
              {words.retry}
            </button>
          )}
        </div>
        {parent && (
          <span>
            {words.parent} · {parent.source.procedure_id} · {labels.revision}{' '}
            {parent.source.revision} · {labels.step} {parent.step}
          </span>
        )}
        <small>{words.help}</small>
        {(!inline || trail.length > 1) && controls}
      </div>
      {!allowed || view.error || reading === null ? (
        <p className="lean-caution" role="alert">
          {problem === 'cycle' ? words.cycle : words.unavailable}
        </p>
      ) : !reading || !detail ? (
        <LeanLoading {...view} />
      ) : (
        <>
          <div className="lean-line">
            <div>
              <h3 dir="auto" lang={reading.language}>
                {reading.title}
              </h3>
              <span>
                {link.procedure_id} · {labels.approved} · {labels.revision} {link.revision}
              </span>
              <RevisionDetails detail={detail} language={reading.language} />
            </div>
            <label>
              {words.language}
              <select
                value={reading.language}
                onChange={(e) =>
                  follow([...trail.slice(0, -1), { link, requested: e.target.value }])
                }
              >
                {reading.languages.map((c) => (
                  <option key={c} value={c}>
                    {languageNameIn(c, labels.locale)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {reading.missing && (
            <p className="lean-caution" role="status">
              {labels.unavailable}
            </p>
          )}
          {reading.newer && <p className="lean-caution">{labels.earlier(reading.newer)}</p>}
          {detail.held && (
            <p className="lean-caution" role="alert">
              {labels.hold}
            </p>
          )}
          {reading.steps.map((step, n) => (
            <div
              key={link.procedure_id + '/' + link.revision + '/' + n}
              lang={reading.language}
              className="sop-reference-step"
            >
              <IllustratedStep
                step={step}
                fullImages={detail.content.paper?.full_images}
                index={n}
                language={reading.language}
                owner={owner}
                source={link}
                openLink={(next) =>
                  navigate([...trail, { link: next, requested: reading.language }])
                }
                changed={detail.links_changed}
              />
            </div>
          ))}
        </>
      )}
      {controls}
    </section>
  );
}
