import { useUiText, type UiKey } from './interfaceLanguage';
import { matchesWord } from './procedureManuals/wordIdentity';
import { UiFailure } from './interfaceLanguage/issue';
import { useState } from 'react';
import { permittedCopies } from './procedureAccess/rules';
import { verifyFeedbackCode, verifyPrintedCode, verifySameCodes } from './procedureFeedback/paper';
import { acceptsFeedback } from './procedureFeedback/policy';
import { ChevronLeft, FileText, MapPin } from 'lucide-react';
import { IssueCopy } from './procedureCopies/IssueCopy';
import { sidecarCall } from '../hooks/useSidecar';
import type { ProcedureResponse, SopLink, SopPaper } from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { useLeanData, useLeanTask, type ProcedureLink } from './leanHooks';
import { LeanLoading, LeanPrint, LeanProblem } from './LeanShared';
import { languageName, operationFields, verifyInstruction } from './procedureWork';
import { ProcedureSheet } from './ProcedureSheet';
import { SopLinked } from './SopLinked';
import { SopPaperSettings } from './SopPaperSettings';
import { StationCards } from './procedurePaper/StationCards';
import { stationAllowed } from './procedurePaper/stationAllowed';
import { printLayout, verifyCover } from './sopCoverWork';
import { loadAttachment, type SopPictures } from './sopFiles';

type Selection = { items: SopLink[]; work: ProcedureLink; current?: string };
type Copy = {
  detail: ProcedureResponse;
  source: SopLink;
  pictures: SopPictures;
  languages: string[];
};

async function prepare(owner: LeanOwner, { items, work, current }: Selection, signal: AbortSignal) {
  const copies: Copy[] = [];
  let bytes = 0;
  for (const source of items) {
    const detail = await lean.procedure(owner, { ...source, ...operationFields(work) }, signal);
    permittedCopies(detail.reader_print);
    if (
      detail.selected.status !== 'approved' ||
      detail.selected.procedure_id !== source.procedure_id ||
      detail.current?.procedure_id !== source.procedure_id ||
      detail.current.status !== 'approved' ||
      detail.content.procedure_id !== source.procedure_id ||
      detail.selected.revision !== source.revision ||
      detail.current?.revision !== (current ?? source.revision)
    )
      throw new UiFailure('{id} changed. Refresh and select the approved revision again.', {
        id: source.procedure_id,
      });
    if (acceptsFeedback(detail)) await verifyFeedbackCode(source, detail.feedback_grid);
    if (detail.history_grid != null)
      await verifyPrintedCode('HISTORY/' + source.procedure_id, detail.history_grid);
    signal.throwIfAborted();
    const { content } = detail;
    const pictures: SopPictures = {};
    for (const step of content.steps) {
      for (const media of step.media ?? []) {
        if (media.duration_ms || pictures[media.sha256]) continue;
        bytes += media.size;
        if (bytes > 48 * 1024 * 1024)
          throw new UiFailure(
            'These photos are too large for one print job. Select fewer procedures.',
          );
        pictures[media.sha256] = (await loadAttachment(owner, { ...source, media }, signal)).url;
      }
    }
    copies.push({
      source,
      detail,
      pictures,
      languages: [content.language, ...(content.translations ?? []).map((entry) => entry.language)],
    });
  }
  return copies;
}

export function SopOutput({
  owner,
  items,
  current,
  work = {},
  language,
  close,
}: Selection & { owner: LeanOwner; language?: string; close: () => void }) {
  const t = useUiText();
  const view = useLeanData(owner, prepare, { items, work, current });
  return (
    <div className="lean-stack">
      <div className="lean-actions">
        <button type="button" onClick={close}>
          <ChevronLeft size={15} />
          {current ? t('Back to steps') : t('Back to procedures')}
        </button>
        <h3>{items.length > 1 ? items.length + ' ' + t('procedures') : t('Print preview')}</h3>
      </div>
      {view.data ? (
        <Prepared owner={owner} copies={view.data} language={language} work={work} />
      ) : (
        <LeanLoading {...view} />
      )}
    </div>
  );
}

function Prepared({
  owner,
  copies,
  language,
  work,
}: {
  owner: LeanOwner;
  copies: Copy[];
  language?: string;
  work: ProcedureLink;
}) {
  const t = useUiText();
  const [selection, select] = useState(language ?? 'source');
  const [tracking, track] = useState(false);
  const [card, showCard] = useState(false);
  const [paper, change] = useState<SopPaper>();
  const [linked, open] = useState<{ source: SopLink; language: string }>();
  const [notice, report] = useState<UiKey | ''>('');
  const task = useLeanTask();
  const first = copies[0];
  const common = first.languages.filter((code) =>
    copies.every((item) => item.languages.includes(code)),
  );
  const prints = copies.flatMap((copy) =>
    (selection === 'all'
      ? copy.languages
      : [selection === 'source' ? copy.detail.content.language : selection]
    ).map((code) => ({ copy, code })),
  );
  const single = prints.length === 1;
  const options = paper ?? printLayout(first.detail.content.paper);
  const canPost =
    owner.procedures &&
    single &&
    !work.job &&
    !work.serial &&
    !work.task &&
    !work.operationId &&
    !work.copyId &&
    !work.occurrence &&
    stationAllowed(first.detail);
  const canTrack =
    owner.supervise &&
    single &&
    !work.job &&
    !work.operationId &&
    !work.serial &&
    first.source.revision === first.detail.current?.revision;
  const sheets = (interactive: boolean, tracked?: { copyId: string; location: string }) =>
    prints.map(({ copy, code }) => (
      <ProcedureSheet
        key={copy.source.procedure_id + ':' + code}
        detail={copy.detail}
        language={code}
        pictures={copy.pictures}
        tracked={tracked}
        paper={paper}
        job={work.job}
        operation={tracked ? undefined : work.operation}
        operationId={work.operationId}
        serial={work.serial}
        openLink={interactive ? (source) => open({ source, language: code }) : undefined}
      />
    ));
  async function verify(signal: AbortSignal, station = false) {
    for (const { source, detail } of copies) {
      const fresh = await lean.procedure(
        owner,
        station
          ? { ...source, check_library_holds: true }
          : { ...source, ...operationFields(work) },
        signal,
      );
      permittedCopies(fresh.reader_print);
      if (station && fresh.held)
        throw new Error(t('Work is on hold. Ask the supervisor to check it before issuing paper.'));
      if (station && fresh.links_changed?.length)
        throw new Error(
          t(
            'A linked procedure changed. Review the steps and approve a current revision before issuing paper.',
          ),
        );
      if (station && !stationAllowed(fresh))
        throw new Error(t('Refresh and select the current approval before issuing paper.'));
      verifyInstruction(detail, fresh);
      verifySameCodes(detail, fresh);
      if ((paper ?? detail.content.paper)?.cover) verifyCover(detail, fresh);
    }
  }
  async function word(signal: AbortSignal): Promise<UiKey> {
    report('');
    const { source, detail } = first;
    const file = await lean.sopWord(
      owner,
      {
        ...source,
        ...operationFields(work),
        serial: work.serial || null,
        expected_current: detail.current!.revision,
        held: !!detail.held,
        language: prints[0].code,
        paper: options,
      },
      signal,
    );
    if (!matchesWord(file, source, prints[0].code))
      throw new Error(t('Refresh and select this revision again.'));
    await verify(signal);
    signal.throwIfAborted();
    const saved = await sidecarCall<{ saved: boolean }>('service.sop-save-word', {
      procedure: file.procedure_id,
      revision: file.revision,
      encoded: file.data,
    });
    return saved.saved
      ? 'Editable copy saved. Use Procedures to approve changes.'
      : 'Save cancelled.';
  }
  if (card && canPost)
    return (
      <StationCards
        owner={owner}
        detail={first.detail}
        language={prints[0].code}
        verify={(signal) => verify(signal, true)}
        close={() => showCard(false)}
      />
    );
  if (tracking && canTrack)
    return (
      <IssueCopy
        owner={owner}
        source={first.source}
        title={first.detail.content.title}
        station={first.detail.content.station}
        code={prints[0].code}
        paper={options ?? {}}
        verify={(signal) => verify(signal, true)}
        sheet={(stamp) => sheets(false, stamp)}
        back={() => track(false)}
      />
    );
  if (linked)
    return (
      <SopLinked
        owner={owner}
        source={linked.source}
        language={linked.language}
        back={() => open(undefined)}
      />
    );
  return (
    <>
      <fieldset className="lean-panel lean-stack" disabled={task.busy}>
        <div className="lean-actions">
          <label>
            {t('Copies to print')}
            <select
              value={selection}
              onChange={(e) => {
                select(e.target.value);
                report('');
              }}
            >
              <option value="source">{t('Original language of each procedure')}</option>
              {common.map((code) => (
                <option key={code} value={code}>
                  {languageName(code)}
                </option>
              ))}
              {copies.some((copy) => copy.languages.length > 1) && (
                <option value="all">{t('All approved languages')}</option>
              )}
            </select>
          </label>
          <LeanPrint owner={owner} verify={verify}>
            {sheets(false)}
          </LeanPrint>
          {single && (
            <button type="button" onClick={() => void task.run(word, report)}>
              <FileText size={16} />
              {task.busy ? t('Preparing Word…') : t('Save editable Word')}
            </button>
          )}
          {canPost && (
            <button type="button" onClick={() => showCard(true)}>
              {t('Two-sided station QR card')}
            </button>
          )}
          {canTrack && (
            <button type="button" onClick={() => track(true)}>
              <MapPin size={16} /> {t('Track a paper copy')}
            </button>
          )}
        </div>
        {!single && (
          <small>
            {t('Print')} {prints.length}{' '}
            {t('copies together. Choose one procedure and language for an editable Word file.')}
          </small>
        )}
        <details>
          <summary>{t('Page setup')}</summary>
          {copies.length > 1 && (
            <p>
              {paper
                ? t('Using these settings for the whole batch.')
                : t(
                    'Each procedure uses its saved settings. Change a setting below to give all copies the same layout.',
                  )}
            </p>
          )}
          <SopPaperSettings
            paper={options}
            change={(next) => {
              change(printLayout(next));
              report('');
            }}
          />
          {paper && (
            <button
              type="button"
              onClick={() => {
                change(undefined);
                report('');
              }}
            >
              {t('Use saved settings')}
            </button>
          )}
        </details>
        {notice && <p role="status">{t(notice)}</p>}
        <LeanProblem message={task.error} />
      </fieldset>
      <div className="lean-preview sop-preview">{sheets(true)}</div>
    </>
  );
}
