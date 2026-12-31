import { formatUi } from './interfaceLanguage/issue';
import { issueText } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useId, useRef, useState } from 'react';
import { ListPlus, Check, Printer, Minus } from 'lucide-react';
import type { LeanVersion } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { useLeanDraft } from './leanDrafts';
import { useLeanData, useLeanTask } from './leanHooks';
import { LeanHeading, LeanLoading, LeanPrint, LeanProblem } from './LeanShared';
import {
  kanban,
  type KanbanPrintAction,
  type ReleasedCard,
  type KanbanLayout,
  type KanbanSize,
  type KanbanTarget,
} from './kanbanClient';
import { BinStatus } from './KanbanBinStatus';
import { binLayout, placementReady } from './kanbanLabels';
import { KanbanSheets } from './KanbanSheets';
import { labelStatus, printNames, verifySelection } from './kanbanCards';
import { capacity, layouts, printLabels, printProblem, sizes } from './kanbanPaper';

export function KanbanPrint({
  owner,
  selection,
  close,
  confirmed,
}: {
  owner: LeanOwner;
  selection: LeanVersion[];
  close: () => void;
  confirmed: () => void;
}) {
  const t = useUiText();
  const query = { card_ids: selection.map((item) => item.key), show: 'all' as const };
  const view = useLeanData(owner, kanban.cards, query);
  const task = useLeanTask();
  const [size, setSize] = useLeanDraft<KanbanSize>(['label-size'], 'standard');
  const [template, setTemplate] = useLeanDraft<KanbanLayout>(['label-template'], 'both');
  const [paper, setPaper] = useLeanDraft<'letter' | 'a4'>(['kanban-paper'], 'letter');
  const [cutLines, setCutLines] = useLeanDraft<boolean>(['kanban-cut-lines'], true);
  const preview = useRef<HTMLDivElement>(null);
  const [pencil, setPencil] = useState<boolean>();
  const [target, setTarget] = useState<'card' | KanbanTarget>('card');
  const [secondAction, setSecondAction] = useState<KanbanTarget>();
  const secondary = template === 'back' ? secondAction : undefined;
  const [copies, setCopies] = useState(1);
  const [notice, setNotice] = useState('');
  const instructions = useId();
  let rows: ReleasedCard[] = [];
  let error = '';
  if (view.data) {
    try {
      rows = verifySelection(selection, view.data.items);
    } catch (reason) {
      error = String(reason instanceof Error ? issueText(reason, t) : reason);
    }
  }
  const options = { rows, size, template, pencil, copies, paper, target, secondary, cutLines };
  const problem = printProblem(options, t);
  const pieces = problem ? 0 : printLabels(options).length;
  const sheets = Math.ceil(pieces / capacity[size]);
  const queued = rows.every((row) => labelStatus(row) === 'queued');
  const placed = rows.every((row) => labelStatus(row) === 'placed');
  const placeByBin = rows.every((row) => row.first_bin_status != null);
  const canPlace =
    !problem &&
    binLayout(template) &&
    (view.data?.access
      ? placementReady(rows, template)
      : template === 'both' || template === 'bin');
  async function verify(signal: AbortSignal) {
    const fresh = await kanban.cards(owner, query, signal);
    const current = verifySelection(selection, fresh.items);
    if (current.some((row, i) => !!row.card.supplier !== !!rows[i].card.supplier)) {
      owner.lost();
      throw new Error(t('Access changed. Reopen the card before printing.'));
    }
    if (printProblem({ ...options, rows: current }))
      throw new Error(t('Check the current codes before printing.'));
  }
  function record(action: KanbanPrintAction) {
    if (task.busy || (action === 'place' && !canPlace)) return;
    const ids = rows.map((row) => row.print_id ?? '0');
    void task.run(
      (signal) =>
        kanban.print(
          owner,
          {
            cards: selection,
            ...(view.data?.access ? { action, expected_prints: ids } : {}),
            ...(action === 'printed' ? { size, layout: template } : {}),
            ...(action === 'place' && placeByBin && view.data?.access ? { layout: template } : {}),
          },
          signal,
        ),
      () => {
        if (action === 'place') {
          confirmed();
          return;
        }
        setNotice(
          action === 'queue'
            ? t('Added to the shared print queue.')
            : action === 'unqueue'
              ? t('Removed from the queue.')
              : binLayout(template)
                ? t('Printing confirmed. Place the labels at the bins, then confirm placement.')
                : t('Printed'),
        );
        view.reload();
      },
    );
  }
  return (
    <>
      <LeanHeading title={t('Print preview')} back={close}>
        {rows.length > 0 && !problem && (
          <LeanPrint owner={owner} disabled={task.busy} verify={verify}>
            <KanbanSheets {...options} />
          </LeanPrint>
        )}
      </LeanHeading>
      <div className="lean-body lean-stack">
        {!view.data ? (
          <LeanLoading {...view} />
        ) : error ? (
          <LeanProblem message={error} />
        ) : (
          <>
            <fieldset className="kb-print-tools lean-panel lean-stack" disabled={task.busy}>
              <div className="lean-toolbar">
                <label className="lean-grow">
                  {t('Template')}
                  <select
                    value={template}
                    onChange={(e) => setTemplate(e.target.value as KanbanLayout)}
                  >
                    {Object.entries(layouts).map(([key, name]) => (
                      <option value={key} key={key}>
                        {t(name)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="lean-grow">
                  {t('Cut size')}
                  <select value={size} onChange={(e) => setSize(e.target.value as KanbanSize)}>
                    {Object.entries(sizes).map(([key, name]) => (
                      <option value={key} key={key}>
                        {t(name)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('Paper')}
                  <select
                    disabled={size === 'a4'}
                    value={size === 'a4' ? 'a4' : paper}
                    onChange={(e) => setPaper(e.target.value as 'letter' | 'a4')}
                  >
                    <option value="letter">{t('US Letter')}</option>
                    <option value="a4">A4</option>
                  </select>
                </label>
                <label className="kb-copies">
                  {t('Copies')}
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={copies || ''}
                    onChange={(e) => setCopies(Number(e.target.value))}
                  />
                </label>
              </div>
              <div className="lean-toolbar">
                <label>
                  {t('QR action')}
                  <select
                    value={target}
                    onChange={(e) => setTarget(e.target.value as typeof target)}
                  >
                    <option value="card">{t('Card setting · refill on bins')}</option>
                    <option value="refill">{t('Refill on all')}</option>
                    <option value="procedure">{t('View SOP on all')}</option>
                    <option value="procedure2">{t('View second SOP')}</option>
                    <option value="supplier">{t('Supplier on all')}</option>
                    <option value="supplier2">{t('Second email')}</option>
                  </select>
                </label>
                {template === 'back' && (
                  <label>
                    {t('Second QR on the back')}
                    <select
                      value={secondary ?? ''}
                      onChange={(e) =>
                        setSecondAction((e.target.value || undefined) as KanbanTarget | undefined)
                      }
                    >
                      <option value="">{t('Leave off')}</option>
                      <option value="refill">{t('Refill on all')}</option>
                      <option value="procedure">{t('View SOP on all')}</option>
                      <option value="procedure2">{t('View second SOP')}</option>
                      <option value="supplier">{t('Supplier on all')}</option>
                      <option value="supplier2">{t('Second email')}</option>
                    </select>
                  </label>
                )}
                {['pull', 'both'].includes(template) && (
                  <label>
                    {t('Write-on history')}
                    <select
                      value={pencil === undefined ? 'saved' : pencil ? 'yes' : 'no'}
                      onChange={(e) =>
                        setPencil(e.target.value === 'saved' ? undefined : e.target.value === 'yes')
                      }
                    >
                      <option value="saved">{t('Use saved design')}</option>
                      <option value="yes">{t('Add a line on each pull card')}</option>
                      <option value="no">{t('Leave off')}</option>
                    </select>
                  </label>
                )}
                {size !== 'a4' && (
                  <label className="lean-check">
                    <input
                      type="checkbox"
                      checked={cutLines}
                      onChange={(event) => setCutLines(event.target.checked)}
                    />
                    {t('Print cut lines')}
                  </label>
                )}
                <div className="kb-totals">
                  <b>
                    {rows.length} {rows.length === 1 ? t('card ID') : t('card IDs')} · {pieces}{' '}
                    {pieces === 1 ? t('piece') : t('pieces')} · {sheets}{' '}
                    {sheets === 1 ? t('sheet') : t('sheets')}
                  </b>
                  <small>
                    {size === 'a4' || paper === 'a4' ? 'A4' : t('Letter')}{' '}
                    {t('portrait · 100% actual size · headers and footers off')}
                  </small>
                </div>
              </div>
              {rows.some((row) => row.card.second_bin) && (
                <small>{t('Both bins use one refill request, even with extra copies.')}</small>
              )}
              {rows.some((row) => row.card.design?.barcode || row.card.design?.code128) &&
                ['credit', 'compact'].includes(size) &&
                (template === 'pull' || template === 'both') && (
                  <small>{t('Print order log backs for barcodes on small pull cards.')}</small>
                )}
              {secondary && (
                <small>
                  {t(
                    'Two codes keep the order log and leave off buyer prices. Scanning opens the card for review.',
                  )}
                </small>
              )}
              {!secondary &&
                rows.some((row) => row.card.supplier?.price || row.card.supplier?.carriage) &&
                !['bin', 'first', 'second'].includes(template) && (
                  <p className="lean-caution">
                    {t(
                      'These pull cards or backs include buyer prices. Check where the paper will be used.',
                    )}
                  </p>
                )}
            </fieldset>
            {problem && <LeanProblem message={problem} />}
            <LeanProblem message={task.error} />
            {notice && (
              <p className="lean-confirm" role="status">
                {notice}
              </p>
            )}
            {owner.supervise && (
              <section className="lean-stack tight kb-print-state">
                <div className="lean-line">
                  <div>
                    <b>
                      {rows.length === 1
                        ? t(printNames[labelStatus(rows[0])])
                        : formatUi(t('{count} of {total} need labels'), {
                            count: rows.filter((row) => row.needs_label).length,
                            total: rows.length,
                          })}
                    </b>
                    <small id={instructions}>
                      {t(
                        'Confirm only after you check the paper. A PDF or cancelled print leaves the status alone.',
                      )}
                    </small>
                  </div>
                  <div className="lean-actions">
                    {view.data.access && (
                      <>
                        <button
                          type="button"
                          disabled={task.busy}
                          onClick={() => record(queued ? 'unqueue' : 'queue')}
                        >
                          {queued ? <Minus size={16} /> : <ListPlus size={16} />}
                          {queued ? t('Remove from queue') : t('Add to print queue')}
                        </button>
                        <button
                          type="button"
                          aria-describedby={instructions}
                          disabled={task.busy || !!problem}
                          onClick={() => record('printed')}
                        >
                          <Printer size={16} />
                          {t('Confirm printed')}
                        </button>
                      </>
                    )}
                    {!placed && binLayout(template) && (
                      <button
                        type="button"
                        aria-describedby={instructions}
                        disabled={task.busy || !canPlace}
                        onClick={() => record('place')}
                      >
                        <Check size={16} />
                        {t('Confirm labels placed')}
                      </button>
                    )}
                  </div>
                </div>
                {rows.length === 1 && <BinStatus row={rows[0]} />}
                {rows.length > 1 && (
                  <details>
                    <summary>{t('Check each card and version')}</summary>
                    {rows.map((row) => (
                      <p key={row.card.card_id}>
                        {row.card.card_id} · V{row.version} · {row.card.part_number} ·{' '}
                        {t(printNames[labelStatus(row)])}
                        <BinStatus row={row} />
                      </p>
                    ))}
                  </details>
                )}
              </section>
            )}
            {!problem && (
              <>
                <div className="kb-paper-tools">
                  <strong>{t('Printable sheets')}</strong>
                  <span>
                    {size === 'a4'
                      ? t('Full sheet · no trimming')
                      : cutLines
                        ? t('Cut along the dashed lines at actual size.')
                        : t('Cut lines off')}
                  </span>
                  {sheets > 1 && (
                    <label>
                      {t('Go to sheet')}{' '}
                      <select
                        value=""
                        onChange={(e) => {
                          const sheet = preview.current?.querySelector<HTMLElement>(
                            '[data-page="' + e.target.value + '"]',
                          );
                          sheet?.scrollIntoView({ block: 'start', inline: 'nearest' });
                        }}
                      >
                        <option value="" disabled>
                          {t('Choose a sheet')}
                        </option>
                        {Array.from({ length: sheets }, (_, i) => (
                          <option key={i} value={i + 1}>
                            {i + 1} / {sheets}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                <div
                  ref={preview}
                  className="lean-preview kb-print-preview"
                  tabIndex={0}
                  aria-label={t('Printable sheets')}
                >
                  <KanbanSheets {...options} />
                </div>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
