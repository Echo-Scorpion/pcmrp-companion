import type { Card, KanbanTarget } from './kanbanClient';
import { LeanImage, LeanQr } from './LeanShared';
import { cardCode, codeGrid, headings, sourceNames, targetNames } from './kanbanCards';
import { capacity, printLabels, ticketLanguage, type SheetOptions } from './kanbanPaper';
import { headerInk } from './kanbanAppearance';
import type { UiText } from './interfaceLanguage';
import { languageDirection } from '../localization/locales';
import './kanban.css';

type Ticket = {
  card: Card;
  version?: string;
  grid?: string[];
  barcode?: string | null;
  bin?: string;
  back?: boolean;
  target?: KanbanTarget;
  secondary?: KanbanTarget;
  secondGrid?: string[];
  pencil?: boolean;
  size: SheetOptions['size'];
};

function Barcode({
  pattern,
  value,
  extended,
}: {
  pattern?: string | null;
  value: string;
  extended: boolean;
}) {
  const format = extended ? 'Code 128' : 'Code 39';
  if (!pattern)
    return (
      <span dir="ltr">
        {format} · {value}
      </span>
    );
  let x = 12;
  let bars = '';
  for (const mark of pattern) {
    // ReportLab Code 128 uses A–D for black modules one to four units
    // wide and a–d for white. Keep the established Code 39 mapping intact.
    const width = extended
      ? mark.toUpperCase().charCodeAt(0) - 64
      : mark === 'B' || mark === 'S'
        ? 3
        : 1;
    if (extended ? mark === mark.toUpperCase() : mark.toLowerCase() === 'b')
      bars += 'M' + x + ' 0h' + width + 'v25h-' + width + 'z';
    x += width;
  }
  return (
    <div className="kb-bars" dir="ltr">
      <svg
        role="img"
        aria-label={format + ' ' + value}
        viewBox={'0 0 ' + (x + 12) + ' 25'}
        preserveAspectRatio="none"
      >
        <rect width="100%" height="100%" fill="white" />
        <path d={bars} fill="black" />
      </svg>
      <span>{value}</span>
    </div>
  );
}

function Terms({ card, t }: { card: Card; t: UiText }) {
  const terms = card.supplier;
  const labels = card.design?.headings;
  return (
    <>
      {card.design?.item_code && (
        <span>
          {labels?.item ?? t('Item')} {card.design.item_code}
        </span>
      )}
      {terms?.price && (
        <span>
          {labels?.price ?? t('Price')} {terms.currency} {terms.price}
        </span>
      )}
      {terms?.carriage && (
        <span>
          {labels?.freight ?? t('Freight')} {terms.currency} {terms.carriage}
        </span>
      )}
    </>
  );
}

export function BinTicket({
  card,
  version,
  grid,
  barcode,
  bin,
  back,
  pencil,
  size,
  target = 'refill',
  secondary,
  secondGrid,
}: Ticket) {
  const paired = !!card.second_bin;
  const destination = bin || [card.bin, card.second_bin].filter(Boolean).join(' + ');
  const labels = card.design?.headings ?? headings;
  // The selected print language belongs to the released version. Retain
  // edited field captions even when the operator changes screen language.
  const { language, t } = ticketLanguage(card);
  const trigger = labels.trigger === headings.trigger ? t('When this many remain') : labels.trigger;
  const refill = labels.refill === headings.refill ? t('Replenish this many') : labels.refill;
  const source = labels.source === headings.source ? t('From') : labels.source;
  const purchase = labels.purchase === headings.purchase ? t('Purchase') : labels.purchase;
  const color = card.design?.header_color;
  const ink = headerInk(color, card.design?.header_text_color);
  const first = card.design?.custom_field_1,
    second = card.design?.custom_field_2;
  const code = version ? cardCode(card.card_id, version, target) : null;
  const otherCode =
    version && back && secondary && secondGrid?.length
      ? cardCode(card.card_id, version, secondary)
      : null;
  const compact = size === 'compact' || size === 'credit';
  const log = back || (pencil && !bin);
  const kind = back ? 'Order log' : bin ? 'Bin label' : 'Pull card';
  const symbol = card.design?.code128 || card.design?.barcode;
  const bars = symbol && (
    <Barcode value={symbol} extended={!!card.design?.code128} pattern={barcode} />
  );
  return (
    <section
      data-fit=""
      data-size={size}
      className="kb-ticket"
      lang={language}
      dir={languageDirection(language)}
      data-kind={card.source_kind}
      data-color={card.design?.color ?? 'auto'}
      data-log={log || undefined}
      data-back={back || undefined}
      data-dual={otherCode ? true : undefined}
    >
      <div
        className="kb-top"
        style={ink && color ? { backgroundColor: color, color: ink } : undefined}
      >
        <b>{t(sourceNames[card.source_kind])}</b>
        <strong>
          {t(kind)} · {paired ? t('Two bins') : t('Single bin')}
        </strong>
        <span>{version ? 'V' + version : t('Draft')}</span>
      </div>
      <div className="kb-print-body">
        <div className="kb-ticket-info">
          <div className="kb-part">
            {labels.part && <small>{labels.part} </small>}
            <bdi>{card.part_number || t('Part number')}</bdi>
          </div>
          {card.description && !back && (
            <div>
              {labels.description && <b>{labels.description} </b>}
              {card.description}
            </div>
          )}
          <div className="kb-place">
            {labels.location && <b>{labels.location} </b>}
            <b>{card.area || t('Destination')}</b> · {destination || t('Bin')}
          </div>
          {(first || second) && (
            <div className="kb-order">
              {first && (
                <span>
                  {labels.custom_1 && <b>{labels.custom_1} </b>}
                  <bdi>{first}</bdi>
                </span>
              )}
              {second && (
                <span>
                  {labels.custom_2 && <b>{labels.custom_2} </b>}
                  <bdi>{second}</bdi>
                </span>
              )}
            </div>
          )}
          {!back && (
            <div className="kb-counts">
              <div>
                <span>{trigger}</span>
                <strong>{(card.trigger || '—') + ' ' + card.stock_unit}</strong>
              </div>
              <div>
                <span>{refill}</span>
                <strong>{(card.refill || '—') + ' ' + card.stock_unit}</strong>
              </div>
            </div>
          )}
          <div className="kb-order">
            <span>
              <b>{source} </b>
              {card.source || t('Source')}
              {card.lead_days != null &&
                ' · ' +
                  (labels.lead || language !== 'en'
                    ? (labels.lead ?? t('Lead days')) + ' ' + card.lead_days
                    : card.lead_days + ' days')}
            </span>
            {card.order_unit && (
              <span>
                <b>{purchase} </b>
                {card.order_quantity + ' ' + card.order_unit}
              </span>
            )}
          </div>
          {!bin && !otherCode && (
            <div className="kb-order">
              <Terms card={card} t={t} />
            </div>
          )}
          {!bin && (back || !compact) && bars}
        </div>
        <div className="kb-symbols">
          {card.photo && !back && <LeanImage photo={card.photo} />}
          {code && grid?.length ? (
            <LeanQr grid={grid} label={code} />
          ) : (
            <div className="kb-draft">{t('QR after release')}</div>
          )}
          <b>{t(targetNames[target])}</b>
        </div>
        {otherCode && secondGrid && secondary && (
          <div className="kb-symbols">
            <LeanQr grid={secondGrid} label={otherCode} />
            <b>{t(targetNames[secondary])}</b>
          </div>
        )}
      </div>
      {bin && card.design?.barcode_on_bins && bars}
      {log && (
        <div className="kb-pencil">
          <div>
            <b>
              {card.source_kind === 'buy'
                ? (labels.ordered ?? t('Date ordered'))
                : (labels.requested ?? t('Requested'))}
            </b>
            <b>
              {card.source_kind === 'buy'
                ? (labels.order_number ?? t('PO number'))
                : (labels.job ?? t('Job or move'))}
            </b>
            <b>
              {card.source_kind === 'buy'
                ? (labels.delivery ?? t('Delivery date'))
                : (labels.refilled ?? t('Refilled'))}
            </b>
          </div>
          {Array.from({ length: back ? (compact ? 2 : size === 'a4' ? 10 : 4) : 1 }, (_, index) => (
            <div key={index}>
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      )}
      <div className="kb-bottom">
        <b dir="ltr">{code || card.card_id || t('Card ID')}</b>
        {otherCode ? (
          <b dir="ltr">{otherCode}</b>
        ) : (
          card.procedure_id && (
            <span>
              {t('SOP')} {[card.procedure_id, card.second_procedure_id].filter(Boolean).join(' · ')}
            </span>
          )
        )}
        {paired && bin && (
          <span dir="ltr">
            {bin === card.bin ? '1' : '2'}
            {language === 'en' ? ' of 2' : ' / 2'}
          </span>
        )}
      </div>
    </section>
  );
}

export function KanbanSheets(options: SheetOptions) {
  const { size, paper = 'letter' } = options;
  const labels = printLabels(options);
  const count = capacity[size];
  return (
    <div className="kb-sheets" data-paper={size === 'a4' ? 'full' : paper}>
      {Array.from({ length: Math.ceil(labels.length / count) }, (_, page) => (
        <div key={page} className="kb-sheet" data-size={size} data-page={page + 1}>
          {labels
            .slice(page * count, (page + 1) * count)
            .map(({ row, target, ...label }, index) => (
              <div key={index} className="kb-piece">
                <BinTicket
                  {...label}
                  card={row.card}
                  size={size}
                  target={target}
                  version={row.version}
                  grid={codeGrid(row, target) ?? undefined}
                  secondGrid={
                    label.secondary ? (codeGrid(row, label.secondary) ?? undefined) : undefined
                  }
                  barcode={row.barcode_pattern}
                />
                {size !== 'a4' && options.cutLines !== false && (
                  <span className="kb-cut-lines" aria-hidden="true" />
                )}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}
