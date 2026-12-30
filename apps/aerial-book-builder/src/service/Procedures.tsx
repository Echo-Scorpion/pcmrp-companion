import { useUiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';
import {
  FinderPeople,
  FolderMove,
  HeaderBand,
  SopFinder,
  SopPictureList,
  type SopFilters,
} from './SopFinder';
import { finderProblem, finderQuery } from './procedureFinder/criteria';
import { SopColorButton, SopColors } from './SopColors';
import { useContext, useState } from 'react';
import { WorkspaceVisitContext } from './workspaceVisit';
import { ArrowRight, ClipboardList, FilePenLine, Folders, Plus, RefreshCw } from 'lucide-react';
import { StationScan } from './stationScan';
import ProcedureLibrary from './procedureLibrary';
import ProcedureArchive from './procedureArchive';
import SiteCopy from './procedureSites/SiteCopy';
import { PhoneCapture } from './procedurePhone/PhoneCapture';
import { SiteTeam } from './procedureSites/SiteTeam';
import ProcedureInsights from './procedureInsights';
import ProcedureAccess from './procedureAccess';
import { InstructionSources } from './InstructionSources';
import { CopyRegister } from './procedureCopies/CopyRegister';
import { feedbackLink, standalone } from './procedureFeedback/code';
import { AuthorFeedback } from './procedureFeedback/AuthorFeedback';
import { FeedbackOnly } from './procedureFeedback/FeedbackOnly';
import { MyFeedback } from './procedureFeedback/MyFeedback';
import { FeedbackSettings } from './procedureFeedback/FeedbackSettings';
import { CompanyMark } from './procedurePaper/CompanyMark';
import { printedHistory, printedReference, scanDirectory } from './procedureLibrary/catalog';
import { HistoryLookup } from './procedureLibrary/HistoryLookup';
import { useReadingLanguage } from './procedureLanguage/languageChoice';
import { ReadingLanguage } from './procedureLanguage/LanguagePicker';
import { SopRequests } from './SopRequests';
import { SopOutput } from './SopOutput';
import VisitorLinks from './postedGuides';
import { timeLabel } from './sopAuthor';
import type {
  ProcedureResponse,
  ProceduresQuery,
  SopRequestRow,
  SopLink,
} from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { instructionScope, useLeanDraft } from './leanDrafts';
import { useLeanData, type LeanPageProps, type ProcedureLink } from './leanHooks';
import { leanDateTime } from './leanValues';
import { LeanGate, LeanHeading, LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import ProcedureEditor, { type ProcedureBase } from './ProcedureEditor';
import { ProcedureHistory, ProcedureLog, ReviewDraft } from './ProcedureReview';
import ProcedureUse from './ProcedureUse';
import { RevisionDetails } from './RevisionDetails';
import TaskBoard from './tasks/TaskBoard';
import type { TaskProcedure } from './tasks/taskClient';
import { parseTaskCode, type TaskScan } from './tasks/taskDisplay';
import {
  displayedProcedure,
  languageName,
  operationFields,
  procedureLink,
  parseStation,
  validOperationLink,
} from './procedureWork';

type Props = LeanPageProps &
  ProcedureLink & {
    onExit?: () => void;
    onOpenPart?: (partNumber: string) => void;
    onRequestReview?: (link: ProcedureLink & { currentRevision: string }) => void;
  };
type FeedbackInbox = { mode: 'author-feedback'; offset: number; fromAlerts?: boolean };
type Page =
  | { mode: 'list' }
  | { mode: 'archive'; target?: { id: string; revision: string } }
  | { mode: 'history'; id: string }
  | { mode: 'insights' }
  | { mode: 'copies' }
  | { mode: 'access' }
  | { mode: 'feedback'; source: SopLink }
  | { mode: 'my-feedback' }
  | FeedbackInbox
  | { mode: 'feedback-settings'; source?: SopLink }
  | { mode: 'company-mark' }
  | { mode: 'tasks'; scan?: TaskScan; assign?: TaskProcedure }
  | { mode: 'library'; scan?: string; move?: SopLink }
  | {
      mode: 'view';
      id: string;
      revision?: string;
      fromLibrary?: { scan?: string };
      fromFeedback?: FeedbackInbox;
      fromAnswer?: true;
      reference?: boolean;
    }
  | { mode: 'requests'; scanned?: boolean }
  | {
      mode: 'edit';
      base?: ProcedureBase;
      translate?: boolean;
      request?: SopRequestRow;
    }
  | { mode: 'log'; id: string; revision: string };
type BoardProps = Props & { owner: LeanOwner; fromAgent: boolean };

function Catalog({
  owner,
  go,
  onHelp,
  link,
}: {
  owner: LeanOwner;
  go: (page: Page) => void;
  onHelp?: () => void;
  link: ProcedureLink;
}) {
  const t = useUiText();
  const [show, filter] = useLeanDraft<NonNullable<ProceduresQuery['show']>>(['sop-view'], 'all');
  const [filters, changeFilters] = useLeanDraft<SopFilters>(['sop-filters'], {});
  const [site, chooseSite] = useLeanDraft(['sop-site-filter'], '');
  const [managingTeam, manageTeam] = useState(false);
  const [photos, pictures] = useLeanDraft(['sop-pictures'], false);
  const [batch, select] = useState<SopLink[]>([]);
  const [printing, print] = useState(false);
  const [requested, choose] = useState(false);
  function switchView(next: NonNullable<ProceduresQuery['show']>) {
    filter(next);
    setOffset(0);
  }
  const [search, setSearch] = useLeanDraft(['search'], '');
  const [offset, setOffset] = useLeanDraft(['offset'], 0);
  const [scan, setScan, clear] = useLeanDraft(['scan'], '');
  const feedback = feedbackLink(scan);
  const independent = standalone(link);
  const move =
    owner.supervise && independent && !requested
      ? ({ procedure_id, revision }: SopLink) =>
          go({ mode: 'library', move: { procedure_id, revision } })
      : undefined;
  const [error, setError] = useState('');
  const [match, setMatch] = useLeanDraft(['match'], !!(link.partNumber || link.operation));
  const filterIssue = finderProblem(filters);
  const view = useLeanData(
    owner,
    lean.procedures,
    {
      ...finderQuery(filters, owner.supervise),
      ...(site ? { site } : {}),
      thumbnails: photos && !requested,
      show: requested ? 'approved' : show,
      offset,
      search: search.trim(),
      part_number: match ? link.partNumber : undefined,
      operation: match ? link.operation : undefined,
    },
    !filterIssue,
  );
  // Do not offer printing until this read confirms the current policy.
  // A pending search can keep a selection, but cannot send it to preview.
  const canPrint = !!view.data && view.data.reader_print !== false;
  const choosing = requested && view.data?.reader_print !== false;
  // Discard the old selection before showing the restricted catalog.
  if (requested && view.data?.reader_print === false) {
    choose(false);
    select([]);
    print(false);
  }
  const awaiting = independent ? (view.data?.awaiting_me ?? 0) : 0;
  const feedbackCount = view.data?.feedback_for_me;
  function openInbox(next: 'returned_to_me' | 'mine') {
    if (show === next) return switchView('all');
    if (next === 'returned_to_me' || awaiting > 0) {
      changeFilters({});
      chooseSite('');
      setSearch('');
      setMatch(false);
    }
    switchView(next);
  }
  const managed =
    owner.supervise && independent && !choosing ? view.data?.managed_sites : undefined;
  if (managingTeam && managed?.length)
    return (
      <SiteTeam
        owner={owner}
        initial={site}
        sites={managed}
        back={() => {
          manageTeam(false);
          view.reload();
        }}
      />
    );
  if (printing && canPrint)
    return (
      <>
        <LeanHeading title={t('Print approved procedures')} back={() => print(false)}>
          <SopColorButton />
        </LeanHeading>
        <div className="lean-body lean-stack">
          <SopOutput owner={owner} work={{}} items={batch} close={() => print(false)} />
        </div>
      </>
    );
  return (
    <>
      <LeanHeading
        title={t('Procedures')}
        onHelp={onHelp}
        help={t(
          'Open a procedure by ID or scan its station label for the current approved revision. Check the job revision before working. To report a problem with a printed sheet, scan its feedback code. Check My feedback for a supervisor’s answer.',
        )}
      >
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
        <button type="button" onClick={() => go({ mode: 'requests' })}>
          {t('Requests')}
        </button>
        {independent && (
          <button type="button" onClick={() => go({ mode: 'my-feedback' })}>
            {t('My feedback')}
          </button>
        )}
        <button type="button" onClick={() => go({ mode: 'tasks' })}>
          <ClipboardList size={16} />
          {t('Track tasks')}
        </button>
        {owner.supervise && !link.job && !link.revision && (
          <button type="button" onClick={() => go({ mode: 'insights' })}>
            {t('Activity dashboard')}
          </button>
        )}
        {owner.supervise && (
          <button type="button" className="lean-primary" onClick={() => go({ mode: 'edit' })}>
            <Plus size={16} />
            {t('New procedure')}
          </button>
        )}
        <SopColorButton />
      </LeanHeading>
      <div className="lean-body lean-stack">
        {link.job && (
          <p className="lean-note">
            {t('Job')} {link.job}
            {link.operationId !== undefined && ' · Operation ' + link.operationId}
            {link.serial && ' · Serial ' + link.serial}
          </p>
        )}
        <form
          className="lean-panel lean-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            if (feedback) {
              if (!independent) {
                setError(t('Open Procedures from the main menu to scan a feedback code.'));
                return;
              }
              clear();
              go({ mode: 'feedback', source: feedback });
              return;
            }
            const history = printedHistory(scan);
            if (history && independent) {
              clear();
              go({ mode: 'history', id: history });
              return;
            }
            const printed = printedReference(scan);
            if (printed && !link.job && !link.revision) {
              clear();
              go({ mode: 'view', ...printed, reference: true });
              return;
            }
            const location = scanDirectory(scan);
            if (location && !link.job && !link.revision) {
              clear();
              go(
                location === 'REQUEST/SOP'
                  ? { mode: 'requests', scanned: true }
                  : { mode: 'library', scan: location },
              );
              return;
            }
            const card = scan.trim().toUpperCase().startsWith('TASK/') && parseTaskCode(scan);
            if (card) {
              clear();
              go({ mode: 'tasks', scan: card });
              return;
            }
            const next = parseStation(scan);
            if (next) {
              clear();
              go({ mode: 'view', id: next.procedureId });
            } else setError(t('Scan a procedure code or enter the procedure ID.'));
          }}
        >
          <label className="lean-grow">
            {t('Scan station code or enter procedure ID')}
            <input
              value={scan}
              maxLength={70}
              autoComplete="off"
              placeholder={
                independent
                  ? t('Procedure ID, station, feedback, task or folder code')
                  : t('Procedure ID or a printed station, task or folder code')
              }
              onChange={(e) => {
                setScan(e.target.value);
                setError('');
              }}
            />
          </label>
          <StationScan
            target={link.job || link.revision ? 'work' : 'procedures'}
            onCode={(value) => {
              setScan(value);
              setError('');
            }}
          />
          <button type="submit" disabled={!scan.trim()}>
            <ArrowRight size={17} />
            {feedback ? t('Open feedback') : t('Open procedure')}
          </button>
          <LeanProblem message={error} />
        </form>
        <div className="lean-toolbar">
          {view.data?.sites?.length === 0 && (
            <p className="lean-caution">
              {t('No sites are assigned to you. Ask an administrator to check Procedures access.')}
            </p>
          )}
          {!!view.data?.sites?.length && (
            <label>
              {t('Site')}
              <select
                value={site}
                onChange={(e) => {
                  chooseSite(e.target.value);
                  setOffset(0);
                }}
              >
                <option value="">{t('All my sites')}</option>
                {view.data.sites.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {site && view.error && (
            <button
              type="button"
              onClick={() => {
                chooseSite('');
                setOffset(0);
              }}
            >
              {t('All my sites')}
            </button>
          )}
          {owner.supervise && !choosing && (
            <label>
              {t('Show')}
              <select value={show} onChange={(e) => switchView(e.target.value as typeof show)}>
                <option value="all">{t('Latest revisions')}</option>
                <option value="approved">{t('Approved for work')}</option>
                <option value="mine">{t('Ready for my review')}</option>
                <option value="contributing">{t('Shared with me')}</option>
                <option value="pending">{t('All waiting for review')}</option>
                <option value="draft">{t('Drafts awaiting a first decision')}</option>
                <option value="reviewing">{t('Partly approved')}</option>
                <option value="unassigned">{t('Without named reviewers')}</option>
                <option value="returned_to_me">{t('Returned to me')}</option>
                <option value="returned">{t('Returned for changes')}</option>
                <option value="due">{t('Review due')}</option>
                <option value="linked">{t('Linked procedure changed')}</option>
                <option value="issues">{t('Open holds or feedback')}</option>
              </select>
            </label>
          )}
          <label className="lean-grow">
            {t('Find procedures')}
            <input
              type="search"
              placeholder={t('ID, station, part, folder, tag or wording')}
              maxLength={96}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
            />
          </label>
          {owner.supervise && !choosing && (
            <button
              type="button"
              aria-label={t('Approvals')}
              title={
                awaiting > 0
                  ? formatUi(t('{count} ready for your review across all procedures'), {
                      count: awaiting,
                    })
                  : undefined
              }
              aria-pressed={show === 'mine'}
              onClick={() => openInbox('mine')}
            >
              {t('Approvals')}
              {awaiting > 0 ? ' (' + awaiting + ')' : ''}
            </button>
          )}
          {owner.supervise && !choosing && standalone(link) && !!view.data?.returned_to_me && (
            <button
              type="button"
              aria-pressed={show === 'returned_to_me'}
              onClick={() => openInbox('returned_to_me')}
            >
              {t('Returned to me (')}
              {view.data.returned_to_me})
            </button>
          )}
          {owner.supervise && independent && !choosing && (
            <button
              type="button"
              title={t('Feedback on approved revisions I wrote')}
              onClick={() => go({ mode: 'author-feedback', offset: 0 })}
            >
              {t('Review feedback')}
              {feedbackCount != null ? ' (' + feedbackCount + ')' : ''}
            </button>
          )}
          {!link.job && !link.revision && !choosing && (
            <button type="button" onClick={() => go({ mode: 'library' })}>
              <Folders size={16} />
              {t('Browse folders')}
            </button>
          )}
          {!!managed?.length && (
            <button type="button" onClick={() => manageTeam(true)}>
              {t('Manage site team')}
            </button>
          )}
          {owner.supervise &&
            view.data?.manage_access &&
            !link.job &&
            !link.revision &&
            !choosing && (
              <button type="button" onClick={() => go({ mode: 'access' })}>
                {t('Access and approval')}
              </button>
            )}
          {owner.supervise && independent && !choosing && (
            <button type="button" onClick={() => go({ mode: 'archive' })}>
              {t('Archived procedures')}
            </button>
          )}
          {owner.supervise && !link.job && !link.revision && !choosing && (
            <button type="button" onClick={() => go({ mode: 'copies' })}>
              {t('Paper copies')}
            </button>
          )}
          {owner.supervise &&
            standalone(link) &&
            !choosing &&
            view.data &&
            (!view.data.sites || view.data.manage_access) && (
              <button type="button" onClick={() => go({ mode: 'feedback-settings' })}>
                {t('Feedback settings')}
              </button>
            )}
          {owner.supervise &&
            owner.manageProcedures &&
            standalone(link) &&
            !choosing &&
            view.data && (
              <button type="button" onClick={() => go({ mode: 'company-mark' })}>
                {t('Company mark')}
              </button>
            )}
          {!link.job && !link.revision && (canPrint || choosing) && (
            <button
              type="button"
              aria-pressed={choosing}
              onClick={() => {
                choose(!choosing);
                select([]);
                setOffset(0);
              }}
            >
              {choosing ? t('Cancel selection') : t('Print several')}
            </button>
          )}
          {(link.partNumber || link.operation) && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={match}
                onChange={(e) => {
                  setMatch(e.target.checked);
                  setOffset(0);
                }}
              />
              {t('Match')} {[link.partNumber, link.operation].filter(Boolean).join(' · ')}
            </label>
          )}
        </div>
        <SopFinder
          filters={filters}
          supervise={owner.supervise}
          change={(next) => {
            changeFilters(next);
            setOffset(0);
          }}
          photos={photos}
          choose={pictures}
          batch={choosing}
        />
        {choosing && (
          <div className="lean-line lean-panel">
            <div>
              <strong>
                {batch.length} {t('of 20 selected')}
              </strong>
              <p>
                {t('Choose current approved copies. You can search again and keep your selection.')}
              </p>
            </div>
            <div className="lean-actions">
              {batch.map((item) => (
                <button
                  key={item.procedure_id}
                  type="button"
                  aria-label={t('Remove') + ' ' + item.procedure_id}
                  onClick={() => select(batch.filter((value) => value !== item))}
                >
                  {item.procedure_id} ×
                </button>
              ))}
              <button
                type="button"
                className="lean-primary"
                disabled={!canPrint || !batch.length}
                onClick={() => print(true)}
              >
                {t('Preview selected')}
              </button>
            </div>
          </div>
        )}
        {filterIssue ? (
          <p role="alert" className="lean-alert">
            {t(filterIssue)}
          </p>
        ) : !view.data ? (
          <LeanLoading {...view} />
        ) : (
          <>
            {!view.data.items.length ? (
              <p className="lean-panel">
                {owner.supervise
                  ? t('No matching procedures. Create an instruction or adjust the search.')
                  : t('No matching approved procedures.')}
              </p>
            ) : photos && !choosing ? (
              <SopPictureList
                supervise={owner.supervise}
                move={move}
                items={view.data.items}
                open={(item) =>
                  go({ mode: 'view', id: item.procedure_id, revision: item.revision })
                }
              />
            ) : (
              <div className="lean-scroll">
                <table className="lean-table sop-catalog">
                  <thead>
                    <tr>
                      {choosing && <th>{t('Print')}</th>}
                      <th>{t('Procedure')}</th>
                      <th>{t('Station')}</th>
                      <th>{t('Part / operation')}</th>
                      <th>{t('Revision')}</th>
                      <th>{t('Languages')}</th>
                      <th>{t('Updated')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.data.items.map((item) => (
                      <tr key={item.procedure_id}>
                        {choosing && (
                          <td>
                            <input
                              type="checkbox"
                              aria-label={t('Select') + ' ' + item.title}
                              checked={batch.some(
                                (copy) => copy.procedure_id === item.procedure_id,
                              )}
                              disabled={
                                item.status !== 'approved' ||
                                (batch.length >= 20 &&
                                  !batch.some((copy) => copy.procedure_id === item.procedure_id))
                              }
                              onChange={(e) =>
                                select(
                                  e.target.checked
                                    ? [
                                        ...batch,
                                        {
                                          procedure_id: item.procedure_id,
                                          revision: item.revision,
                                        },
                                      ]
                                    : batch.filter(
                                        (copy) => copy.procedure_id !== item.procedure_id,
                                      ),
                                )
                              }
                            />
                          </td>
                        )}
                        <th scope="row">
                          <HeaderBand item={item} />
                          <button
                            type="button"
                            className="lean-link"
                            onClick={() =>
                              go({ mode: 'view', id: item.procedure_id, revision: item.revision })
                            }
                          >
                            {item.title}
                          </button>
                          <small>
                            {[item.procedure_id, item.folder, ...(item.tags ?? [])]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                          {owner.supervise && <FinderPeople item={item} />}
                          <FolderMove item={item} move={move} />
                          {!!item.step_count && (
                            <small>
                              {item.step_count} {item.step_count === 1 ? t('step') : t('steps')}
                              {!!item.planned_seconds && ' · ' + timeLabel(item.planned_seconds)}
                              {!!item.seconds_per_part &&
                                ' + ' + timeLabel(item.seconds_per_part) + ' / part'}
                            </small>
                          )}
                        </th>
                        <td>{item.station}</td>
                        <td>
                          {item.part_number}
                          <small>{item.operation}</small>
                        </td>
                        <td className={item.status === 'approved' ? 'lean-good' : 'lean-alert'}>
                          {item.revision} · {t(item.status)}
                          {item.review_on && (
                            <small>
                              {t('Review by')} {item.review_on}
                            </small>
                          )}
                          {!!item.open_issues && (
                            <button
                              type="button"
                              className="lean-link"
                              onClick={() =>
                                go({ mode: 'log', id: item.procedure_id, revision: item.revision })
                              }
                            >
                              {t('Open issues (')}
                              {item.open_issues})
                            </button>
                          )}
                          {item.status === 'reviewing' && (
                            <small>
                              {item.approvals} {t('of')} {item.signoffs} {t('signed')}
                            </small>
                          )}
                          {owner.supervise && item.return_note && (
                            <small>
                              {t('Requested changes ·')} {item.return_note}
                            </small>
                          )}
                        </td>
                        <td>{item.languages.map(languageName).join(', ')}</td>
                        <td>{leanDateTime(item.changed_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <LeanPager size={30} next={view.data.next_offset} offset={offset} onPage={setOffset} />
          </>
        )}
      </div>
    </>
  );
}

function Instruction({
  owner,
  detail,
  reference,
  go,
  props,
  reviewed,
  offset,
  setOffset,
}: {
  owner: LeanOwner;
  detail: ProcedureResponse;
  reference?: boolean;
  go: (page: Page) => void;
  props: Props;
  reviewed: (note: string) => void;
  offset: number;
  setOffset: (n: number) => void;
}) {
  const t = useUiText();
  const { content, selected, latest, current } = detail;
  const choice = useReadingLanguage(owner, detail);
  const { language } = choice;
  const local = displayedProcedure(content, language);
  const older = current && current.revision !== selected.revision;
  const id = content.procedure_id;
  const pinned = !!(props.procedureId && props.revision && (props.job || props.operation));
  const reviewOnly =
    !!reference || (pinned && (props.procedureId !== id || props.revision !== selected.revision));
  const open = (revision: string) => go({ mode: 'view', id, revision, reference });
  function revise(translate = false) {
    go({
      mode: 'edit',
      translate,
      base: {
        content,
        selected,
        approvers: detail.approvers,
        accountable_owner: detail.accountable_owner,
        review_pool: detail.review_pool,
        handoff: detail.handoff,
        source_snapshot: detail.source_snapshot,
      },
    });
  }
  return (
    <div className="lean-stack">
      <div className="lean-line">
        <div className="lean-stack tight">
          <h2 lang={language}>{local.title}</h2>
          <p>
            <strong>
              {id} {t('· Revision')} {selected.revision} · {t(selected.status)}
            </strong>{' '}
            · {content.station}
          </p>
          <p className="lean-muted">
            {[content.part_number, content.operation, content.occurrence]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <RevisionDetails detail={detail} language={language} supervise={owner.supervise} />
        </div>
        <ReadingLanguage choice={choice} />
      </div>
      {selected.status !== 'approved' && (
        <p className="lean-caution">
          {t('Private {state} revision. Production use and printing require approval.').replace(
            '{state}',
            t(selected.status),
          )}{' '}
          {selected.approvals} {t('of')} {selected.signoffs} {t('reviews complete.')}
        </p>
      )}
      {owner.supervise && !reference && detail.site_copy && (
        <p className="lean-note">
          {t('Copy from')} · {detail.site_copy.source_site} · {detail.site_copy.source.procedure_id}{' '}
          {t('· Revision')} {detail.site_copy.source.revision}
          {t('. This procedure has its own approval and history.')}
        </p>
      )}
      {owner.supervise && !reference && !!detail.handoff?.contributors.length && (
        <div className="lean-note lean-stack tight">
          <strong>
            {t('Shared with')}{' '}
            {detail.handoff.contributors
              .map(
                (p) =>
                  (p.sid === owner.context.actor_sid ? t('you') : p.name || t('a supervisor')) +
                  (detail.handoff?.unavailable.includes(p.sid) ? ' ' + t('(unavailable)') : ''),
              )
              .join(', ')}
          </strong>
          {detail.handoff.note && (
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {detail.handoff.note}
            </p>
          )}
          {selected.revision === latest.revision &&
            ['draft', 'reviewing'].includes(selected.status) && (
              <small>
                {t('Select')} <b>{t('Create revision')}</b>{' '}
                {t('to make changes. A new save starts a fresh review.')}
              </small>
            )}
        </div>
      )}
      {reference && (
        <section className="lean-panel lean-stack tight" aria-label={t('Printed reference')}>
          <strong>
            {t('Printed reference ·')} {id} {t('· Revision')} {selected.revision}
          </strong>
          <p>
            {t(
              'This copy belongs to the printed cover. To record work, open the instruction on your job or check the current station copy.',
            )}
          </p>
          {current && !older && (
            <div className="lean-actions">
              <button type="button" onClick={() => go({ mode: 'view', id })}>
                {t('Open current station instruction')}
              </button>
            </div>
          )}
        </section>
      )}
      {reviewOnly && !reference && (
        <p className="lean-caution">
          {t('Comparison only. Job')} {props.job} {t('remains on revision')} {props.revision}
          {t('. Return to that instruction to record checks.')}
        </p>
      )}
      {older && (
        <div className="lean-caution lean-stack tight">
          <strong>
            {selected.status === 'approved' ? t('Earlier revision.') + ' ' : ''}
            {t('Revision')} {current.revision} {t('is current at the station.')}
          </strong>
          <p>{current.revision_note}</p>
          {!current.languages.includes(language) && (
            <p>
              {t(
                'This translation is unavailable on the current revision. Do not substitute the older text.',
              )}
            </p>
          )}
          <div className="lean-actions">
            <button
              type="button"
              onClick={() => (reference ? go({ mode: 'view', id }) : open(current.revision))}
            >
              {t('View current revision')}
            </button>
            {props.onRequestReview && selected.status === 'approved' && (
              <button
                type="button"
                onClick={() =>
                  props.onRequestReview?.({
                    procedureId: id,
                    revision: selected.revision,
                    job: props.job,
                    operation: props.operation,
                    operationId: props.operationId,
                    serial: props.serial,
                    occurrence: props.occurrence,
                    partNumber: props.partNumber ?? content.part_number ?? undefined,
                    currentRevision: current.revision,
                  })
                }
              >
                {t('Request revision review')}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="lean-actions">
        {reviewOnly && pinned && (
          <button
            type="button"
            onClick={() => go({ mode: 'view', id: props.procedureId!, revision: props.revision })}
          >
            {t('Return to job revision')}
          </button>
        )}
        {content.part_number && props.onOpenPart && (
          <button type="button" onClick={() => props.onOpenPart?.(content.part_number!)}>
            {t('View part')}
          </button>
        )}
        {owner.supervise && !reference && (
          <>
            {standalone(props) && (
              <button
                type="button"
                onClick={() =>
                  go({
                    mode: 'feedback-settings',
                    source: { procedure_id: id, revision: selected.revision },
                  })
                }
              >
                {t('Procedure feedback')}
              </button>
            )}
            {standalone(props) && selected.status === 'approved' && !older && !reviewOnly && (
              <button
                type="button"
                onClick={() => go({ mode: 'archive', target: { id, revision: selected.revision } })}
              >
                {t('Archive procedure')}
              </button>
            )}
            {selected.status === 'approved' && !older && !reviewOnly && (
              <button
                type="button"
                onClick={() =>
                  go({
                    mode: 'tasks',
                    assign: {
                      ...selected,
                      quick_allowed: !content.steps.some((step) => step.check),
                    },
                  })
                }
              >
                {t('Assign task')}
              </button>
            )}
            {selected.status === 'approved' && !older && !reviewOnly && !detail.sites && (
              <VisitorLinks
                owner={owner}
                title={content.title}
                target={{ procedure_id: id, revision: selected.revision }}
              />
            )}
            {standalone(props) &&
              !reviewOnly &&
              detail.sites &&
              selected.revision === current?.revision &&
              selected.revision === latest.revision &&
              selected.status === 'approved' && (
                <SiteCopy
                  key={id + selected.revision}
                  owner={owner}
                  detail={detail}
                  open={(id, revision) => go({ mode: 'view', id, revision })}
                />
              )}
            {selected.revision === latest.revision ? (
              <>
                <button type="button" onClick={() => revise()}>
                  <FilePenLine size={15} />
                  {t('Create revision')}
                </button>
                {!reviewOnly && !detail.held && !detail.links_changed?.length && (
                  <PhoneCapture
                    owner={owner}
                    draft={content}
                    source={{ revision: selected.revision, status: selected.status, binding: id }}
                    disabled={false}
                    openSaved={open}
                  />
                )}
                {selected.status === 'approved' &&
                  selected.revision === current?.revision &&
                  !reviewOnly &&
                  !detail.held &&
                  !detail.links_changed?.length && (
                    <button type="button" onClick={() => revise(true)}>
                      {t('Translate procedure')}
                    </button>
                  )}
              </>
            ) : (
              latest.revision !== current?.revision && (
                <button type="button" onClick={() => open(latest.revision)}>
                  {t('Open latest draft')}
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => go({ mode: 'log', id, revision: selected.revision })}
            >
              <ClipboardList size={15} />
              {t('Activity and holds')}
            </button>
          </>
        )}
      </div>
      <ProcedureHistory
        owner={owner}
        detail={detail}
        offset={offset}
        page={setOffset}
        open={open}
      />
      <InstructionSources owner={owner} detail={detail} />
      <ProcedureUse
        key={JSON.stringify([
          id,
          selected.revision,
          language,
          props.job,
          props.operation,
          props.operationId,
          props.serial,
        ])}
        owner={owner}
        detail={detail}
        language={language}
        link={procedureLink(props)}
        reviewOnly={reviewOnly}
      />
      {owner.supervise && (
        <ReviewDraft owner={owner} detail={detail} language={language} done={reviewed} />
      )}
    </div>
  );
}

function Viewer({
  props,
  fromAnswer,
  id,
  revision,
  reference,
  go,
  back,
  notice,
}: {
  props: BoardProps;
  fromAnswer: boolean;
  id: string;
  revision?: string;
  reference?: boolean;
  go: (page: Page) => void;
  back: () => void;
  notice: string;
}) {
  const t = useUiText();
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState(notice);
  const view = useLeanData(props.owner, lean.procedure, {
    procedure_id: id,
    revision,
    ...(fromAnswer ? { require_current_approval: true as const } : {}),
    ...operationFields(props),
    history_offset: offset,
  });
  return (
    <>
      <LeanHeading
        title={t('Work instruction')}
        back={back}
        onHelp={props.onHelp}
        help={t(
          'A station code opens the current approved instruction. Job links can specify an earlier revision. Use history to compare the changes. A failed check needs an explanation and supervisor resolution.',
        )}
      >
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
        <SopColorButton />
      </LeanHeading>
      <div className="lean-body lean-stack">
        {message && (
          <p role="status" className="lean-confirm">
            {message}
          </p>
        )}
        {!view.data ? (
          <LeanLoading {...view} />
        ) : view.data.content.procedure_id !== id ||
          view.data.selected.procedure_id !== id ||
          (revision !== undefined && view.data.selected.revision !== revision) ? (
          <LeanProblem
            message={t(
              'The service returned another instruction or revision. Refresh before continuing.',
            )}
          />
        ) : fromAnswer &&
          (view.data.selected.status !== 'approved' ||
            view.data.current?.procedure_id !== id ||
            view.data.current.revision !== revision ||
            view.data.current.status !== 'approved' ||
            view.data.held !== false ||
            view.data.reader_print === false ||
            view.data.link_review_required ||
            view.data.links_changed?.length ||
            view.data.source_review_required) ? (
          <LeanProblem
            message={t(
              'This instruction is no longer available for this answer. Check Procedures for the current approval.',
            )}
          />
        ) : reference && view.data.selected.status !== 'approved' ? (
          <LeanProblem
            message={t(
              'This code does not point to an approved instruction. Check the label with a supervisor.',
            )}
          />
        ) : (
          <Instruction
            owner={props.owner}
            detail={view.data}
            reference={reference}
            go={go}
            props={props}
            offset={offset}
            setOffset={setOffset}
            reviewed={(text) => {
              setMessage(text);
              view.reload();
            }}
          />
        )}
      </div>
    </>
  );
}

function ProcedureBoard(props: BoardProps) {
  const t = useUiText();
  const initial: Page = props.copyId
    ? { mode: 'copies' }
    : props.task
      ? { mode: 'tasks', scan: props.task }
      : props.procedureId
        ? {
            mode: 'view',
            id: props.procedureId,
            revision: props.revision,
            // Keep the approval check on refresh. An explicit history choice starts a new view.
            fromAnswer: props.fromAgent ? true : undefined,
          }
        : { mode: 'list' };
  const [page, setPage] = useLeanDraft<Page>(['page'], initial, (saved) =>
    props.fromAgent ||
    props.copyId ||
    props.task ||
    (props.procedureId && (saved.mode === 'list' || saved.mode === 'view'))
      ? initial
      : saved,
  );
  const [notice, setNotice] = useState('');
  function go(to: Page) {
    setNotice('');
    setPage(to);
  }
  function home() {
    if (props.onExit) props.onExit();
    else go({ mode: 'list' });
  }
  if (!validOperationLink(props))
    return (
      <LeanProblem
        message={t('This operation link is incomplete or invalid. Reopen it from the job or BOM.')}
      />
    );
  if (
    page.mode === 'list' ||
    (page.mode === 'archive' && (!standalone(props) || !props.owner.supervise)) ||
    ((page.mode === 'my-feedback' || page.mode === 'feedback' || page.mode === 'history') &&
      !standalone(props)) ||
    ((page.mode === 'feedback-settings' || page.mode === 'author-feedback') &&
      (!standalone(props) || !props.owner.supervise)) ||
    (page.mode === 'company-mark' &&
      (!standalone(props) || !props.owner.supervise || !props.owner.manageProcedures)) ||
    (!props.owner.supervise &&
      (page.mode === 'access' || page.mode === 'insights' || page.mode === 'copies'))
  )
    return (
      <Catalog owner={props.owner} go={go} link={procedureLink(props)} onHelp={props.onHelp} />
    );
  if (page.mode === 'archive') {
    const open = ({ id, revision }: { id: string; revision: string }) =>
      go({ mode: 'view', id, revision });
    const target = page.target;
    return (
      <ProcedureArchive
        owner={props.owner}
        target={target}
        back={target ? () => open(target) : home}
        home={home}
        open={open}
      />
    );
  }
  if (page.mode === 'my-feedback') return <MyFeedback owner={props.owner} back={home} />;
  if (page.mode === 'author-feedback')
    return (
      <AuthorFeedback
        owner={props.owner}
        offset={page.offset}
        onPage={(offset) => go({ ...page, offset })}
        back={page.fromAlerts ? () => go({ mode: 'tasks' }) : home}
        open={(id, revision) => go({ mode: 'view', id, revision, fromFeedback: page })}
      />
    );
  if (page.mode === 'company-mark') return <CompanyMark owner={props.owner} close={home} />;
  if (page.mode === 'feedback-settings') {
    const source = page.source;
    return (
      <FeedbackSettings
        owner={props.owner}
        procedureId={source?.procedure_id}
        back={
          source
            ? () => go({ mode: 'view', id: source.procedure_id, revision: source.revision })
            : home
        }
      />
    );
  }
  if (page.mode === 'feedback')
    return <FeedbackOnly owner={props.owner} source={page.source} back={home} />;
  if (page.mode === 'history')
    return (
      <HistoryLookup
        id={page.id}
        owner={props.owner}
        back={home}
        open={(revision) => go({ mode: 'view', id: page.id, revision })}
      />
    );
  if (page.mode === 'access') return <ProcedureAccess owner={props.owner} back={home} />;
  if (page.mode === 'copies')
    return (
      <CopyRegister
        owner={props.owner}
        initial={props.copyId}
        back={home}
        open={(id) => go({ mode: 'view', id })}
      />
    );
  if (page.mode === 'insights')
    return (
      <ProcedureInsights
        owner={props.owner}
        back={home}
        open={(id, revision) => go({ mode: 'view', id, revision })}
      />
    );
  if (page.mode === 'library')
    return (
      <ProcedureLibrary
        owner={props.owner}
        back={home}
        pictures={standalone(props) ? () => go({ mode: 'list' }) : undefined}
        scan={page.scan}
        move={page.move}
        open={(row) =>
          go({
            mode: 'view',
            id: row.procedure_id,
            revision: row.revision,
            fromLibrary: { scan: page.scan },
          })
        }
      />
    );
  if (page.mode === 'requests')
    return (
      <SopRequests
        owner={props.owner}
        scanned={page.scanned}
        back={home}
        create={(request) => go({ mode: 'edit', request })}
        open={(source) => go({ mode: 'view', id: source.procedure_id, revision: source.revision })}
      />
    );
  if (page.mode === 'tasks')
    return (
      <TaskBoard
        owner={props.owner}
        link={procedureLink(props)}
        scan={page.scan}
        assign={page.assign}
        openFeedback={
          props.owner.supervise && standalone(props)
            ? () => go({ mode: 'author-feedback', offset: 0, fromAlerts: true })
            : undefined
        }
        close={() =>
          page.assign
            ? go({ mode: 'view', id: page.assign.procedure_id, revision: page.assign.revision })
            : go({ mode: 'list' })
        }
      />
    );
  if (page.mode === 'edit')
    return (
      <ProcedureEditor
        owner={props.owner}
        link={procedureLink(props)}
        base={page.base}
        translate={page.translate}
        request={page.request}
        close={() =>
          page.base
            ? go({
                mode: 'view',
                id: page.base.content.procedure_id,
                revision: page.base.selected.revision,
              })
            : page.request
              ? go({ mode: 'requests' })
              : home()
        }
        saved={(id, revision) => {
          setNotice(
            t('Draft revision {revision} saved. Review before approval.').replace(
              '{revision}',
              () => String(revision),
            ),
          );
          setPage({ mode: 'view', id, revision });
        }}
      />
    );
  if (page.mode === 'log')
    return (
      <>
        <LeanHeading
          title={page.id + ' · ' + t('Activity and holds')}
          back={() => go({ mode: 'view', id: page.id, revision: page.revision })}
        >
          <SopColorButton />
        </LeanHeading>
        <ProcedureLog
          owner={props.owner}
          id={page.id}
          open={(revision) => go({ mode: 'view', id: page.id, revision })}
        />
      </>
    );
  const fromFeedback = page.fromFeedback;
  return (
    <Viewer
      key={page.id + '/' + page.revision}
      props={props}
      fromAnswer={props.fromAgent && page.fromAnswer === true}
      id={page.id}
      revision={page.revision}
      reference={page.reference}
      go={(next) =>
        go(
          fromFeedback && next.mode === 'view' && next.id === page.id
            ? { ...next, fromFeedback }
            : next,
        )
      }
      back={
        fromFeedback
          ? () => go(fromFeedback)
          : page.fromLibrary
            ? () => go({ mode: 'library', scan: page.fromLibrary?.scan })
            : home
      }
      notice={notice}
    />
  );
}

export default function Procedures(props: Props) {
  const link = useContext(WorkspaceVisitContext)?.company;
  const fromAgent = link?.from === 'agent-api' && link.target.page === 'procedures';
  // Never resume a saved edit or job comparison in place of the selected approval.
  const scope = fromAgent
    ? JSON.stringify(['agent-answer', props.procedureId, props.revision])
    : instructionScope(props);
  return (
    <LeanGate {...props} system="procedures" scope={scope}>
      {(owner) => (
        <SopColors>
          <ProcedureBoard {...props} owner={owner} fromAgent={fromAgent} />
        </SopColors>
      )}
    </LeanGate>
  );
}
