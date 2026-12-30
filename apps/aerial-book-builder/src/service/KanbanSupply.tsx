import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useContext, useState } from 'react';
import { Copy, PackageSearch } from 'lucide-react';
import { LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import { kanban, type ReleasedCard, type KanbanLineKey, type KanbanSupply } from './kanbanClient';
import { useLeanData, useLeanTask } from './leanHooks';
import type { LeanOwner } from './leanClient';
import { openPull, supplierDraft, supplierProblem } from './kanbanCards';
import { sameSupplier } from './kanbanInquiryDraft';
import { selectedMail, toList } from './kanbanMail/presets';
import { CompanyNavigation } from './companyLinks';
import { canPreparePurchases } from './userAccess';
import { orderGap, refillProgress } from './kanbanProgress';

export function SupplierContact({
  owner,
  row,
  blocked,
  expanded,
}: {
  owner: LeanOwner;
  row: ReleasedCard;
  blocked: boolean;
  expanded: boolean;
}) {
  const t = useUiText();
  const [copied, setCopied] = useState('');
  const [shown, reveal] = useState(false);
  const navigation = useContext(CompanyNavigation);
  const task = useLeanTask();
  const { card, refill } = row;
  const terms = card.supplier;
  const contact = selectedMail(row);
  if (
    !terms ||
    !owner.purchasing ||
    !owner.supervise ||
    !owner.valid() ||
    card.retired ||
    card.source_kind !== 'buy' ||
    supplierProblem(terms)
  )
    return null;
  if (openPull(row) && !refillProgress(card, refill)) return null;
  // The original full-card inquiry is only meaningful before the first pull.
  // Open requests use the checked remaining quantity in KanbanInquiry.
  const mayPrepare = () =>
    !!navigation &&
    navigation.current === 'kanban' &&
    canPreparePurchases(navigation.session.getSource(), navigation.session.getSnapshot().access);
  const fullCard = !refill && (!navigation || mayPrepare()) ? supplierDraft(row) : '';
  const draft = fullCard.includes('@') ? '' : fullCard;
  function copy(text: string, label: string, inquiry = false) {
    setCopied('');
    void task.run(
      async (signal) => {
        if (inquiry) {
          await navigation?.session.refreshAccess();
          if (!mayPrepare()) throw new Error(t('Check your Purchasing access.'));
        }
        const fresh = await kanban.cards(
          owner,
          { card_ids: [card.card_id], show: 'active' },
          signal,
        );
        const latest = fresh.items[0];
        if (fresh.items.length !== 1 || !latest)
          throw new Error(t('Refresh this card before copying.'));
        if (!latest.card.supplier || !fresh.access?.policy) {
          owner.lost();
          throw new Error(t('Supplier access changed.'));
        }
        if (!sameSupplier(row, latest) || !owner.valid() || (inquiry && !mayPrepare()))
          throw new Error(t('Refresh the card to check the latest refill before copying.'));
        signal.throwIfAborted();
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          throw new Error(t('Select the text and press Ctrl+C to copy it on this device.'));
        }
      },
      () => {
        reveal(false);
        setCopied(label + (' ' + t('copied. Nothing was sent.')));
      },
    );
  }
  return (
    <details
      className="lean-panel lean-stack tight"
      open={expanded || undefined}
      onToggle={(event) => {
        if (!event.currentTarget.open) reveal(false);
      }}
    >
      <summary>
        {draft ? t('Supplier links and email draft') : t('Supplier links and saved addresses')}
      </summary>
      <p>
        {t('Check open orders before contacting')} {card.source}
        {t(
          '. These buttons only copy text. They never open the site, send email or place an order.',
        )}
      </p>
      {terms.links?.map((link, i) => (
        <div className="kb-copy" key={link}>
          <label>
            {t('Supplier link')} {i + 1}
            <input readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
          <button
            type="button"
            disabled={blocked || task.busy}
            onClick={() => copy(link, t('Link'))}
          >
            <Copy size={15} />
            {t('Copy link')} {i + 1}
          </button>
        </div>
      ))}
      {contact?.email && (
        <>
          {(
            [
              ['To', toList(contact)],
              ['CC', contact.cc?.join(', ')],
              ['BCC', shown ? contact.bcc?.join(', ') : undefined],
            ] as const
          ).map(
            ([label, value]) =>
              value && (
                <div className="kb-copy" key={label}>
                  <label>
                    {refill ? formatUi(t('Saved {label}'), { label: t(label) }) : t(label)}
                    <input readOnly value={value} onFocus={(e) => e.target.select()} />
                  </label>
                  <button
                    type="button"
                    disabled={blocked || task.busy}
                    onClick={() => copy(value, t(label))}
                  >
                    <Copy size={15} />
                    {refill ? t('Copy saved') : t('Copy')} {t(label)}
                  </button>
                </div>
              ),
          )}
          {!!contact.bcc?.length && (
            <button
              type="button"
              aria-expanded={shown}
              disabled={blocked || task.busy}
              onClick={() => reveal(!shown)}
            >
              {shown ? t('Hide saved BCC') : t('Show saved BCC')}
            </button>
          )}
          {draft && (
            <>
              <label>
                {t('Full card inquiry · no open refill')}
                <textarea rows={10} readOnly value={draft} onFocus={(e) => e.target.select()} />
              </label>
              <button
                type="button"
                disabled={task.busy || blocked || !mayPrepare()}
                onClick={() => copy(draft, t('Email draft'), true)}
              >
                <Copy size={15} />
                {t('Copy email draft')}
              </button>
              <small>
                {t(
                  'Copy addresses separately. The draft leaves all recipients out of the message body.',
                )}
              </small>
            </>
          )}
        </>
      )}
      {copied && <span role="status">{copied}</span>}
      <LeanProblem message={task.error} />
    </details>
  );
}

export function LineFacts({
  line,
  quantity,
  unit,
  saved = false,
}: {
  line: KanbanSupply;
  quantity?: string;
  unit: string;
  saved?: boolean;
}) {
  const t = useUiText();
  const gap =
    !saved && quantity && line.stock_unit.toUpperCase() === unit.toUpperCase()
      ? orderGap(quantity, line.open_quantity)
      : null;
  return (
    <>
      <div>
        <b>
          {t('PO')} {line.po_number} {t('· line')} {line.line_number}
        </b>{' '}
        · {line.supplier}
      </div>
      <div>
        {line.open_quantity} {line.stock_unit} {saved ? t('open at link time') : t('open')}
      </div>
      {quantity && !saved && (
        <div>
          {gap === null
            ? t('Check the stock unit and open balance.')
            : formatUi(t('{quantity} {unit} needed'), { quantity, unit }) +
              ' · ' +
              (gap === '0'
                ? t('Enough by quantity alone')
                : formatUi(t('{gap} {unit} short on this line'), { gap, unit }))}
        </div>
      )}
      <div>
        {line.expected_date ? t('Expected') + ' ' + line.expected_date : t('No expected date')}
        {line.split
          ? ' ' + t('· Split promise · check each date in Purchase orders')
          : line.promised_date
            ? ' ' + t('· Promised') + ' ' + line.promised_date
            : ''}
      </div>
    </>
  );
}

export function KanbanOrders({
  owner,
  row,
  blocked,
  link,
}: {
  owner: LeanOwner;
  row: ReleasedCard;
  blocked: boolean;
  link: (key: KanbanLineKey) => void;
}) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const { card, refill, version } = row;
  const active = refill?.state === 'requested' || refill?.state === 'reordered';
  const linked = active ? refill.line : null;
  const [search, setSearch] = useState(linked?.po_number ?? '');
  const lookingForLink = linked && search.trim() === linked.po_number;
  const matchesLink = (line: KanbanSupply) =>
    linked?.order_id === line.order_id && linked.line_id === line.line_id;
  const query = useLeanData(
    owner,
    kanban.desk,
    { view: 'supply', card_id: card.card_id, version, offset, search: search.trim() },
    open,
  );
  const remaining = active ? refillProgress(card, refill)?.remaining : card.refill;
  return (
    <div className="lean-stack tight">
      <button
        type="button"
        disabled={blocked}
        aria-expanded={open}
        onClick={() => {
          if (!open) query.reload();
          setOpen(!open);
        }}
      >
        <PackageSearch size={17} />
        {open ? t('Hide open orders') : t('Check open orders')}
      </button>
      {open && (
        <section className="lean-stack tight kb-orders" aria-label={t('Open purchase lines')}>
          <p>
            {t('Issued Companion orders for')} {card.part_number} {t('in')} {card.stock_unit}
            {t('. Check dates and other jobs using this supply. A link does not reserve it.')}
          </p>
          {active && (
            <small>
              {t(
                'Each line is compared separately. Receipts reduce the order balance. Only bin placement reduces this request.',
              )}
            </small>
          )}
          <label>
            {t('Find PO number')}
            <input
              type="search"
              maxLength={96}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
            />
          </label>
          {linked && (
            <button
              type="button"
              onClick={() => {
                setSearch(lookingForLink ? '' : linked.po_number);
                setOffset(0);
              }}
            >
              {lookingForLink
                ? t('Show all open orders')
                : t('Find linked PO') + ' ' + linked.po_number}
            </button>
          )}
          {!query.data ? (
            <LeanLoading {...query} />
          ) : (
            <>
              {lookingForLink && !query.data.supply.some(matchesLink) ? (
                <p className="lean-caution">
                  {t(
                    'The linked line is missing from this page. Check its latest receipts and balance in Purchase orders.',
                  )}
                </p>
              ) : (
                !query.data.supply.length && (
                  <p>
                    {t(
                      'No matching open line on this page. Check Purchase orders for other sources.',
                    )}
                  </p>
                )
              )}
              {query.data.supply.map((line) => {
                const taken = line.linked_card && line.linked_card !== card.card_id;
                const currentLink = matchesLink(line);
                const same = currentLink && linked?.revision === line.revision;
                return (
                  <article
                    key={line.order_id + '/' + line.line_id}
                    className="lean-panel lean-stack tight"
                  >
                    {currentLink && !same && !taken && (
                      <b>
                        {t('Linked line · now at revision')} {line.revision}
                      </b>
                    )}
                    <LineFacts
                      line={line}
                      quantity={taken ? undefined : remaining}
                      unit={card.stock_unit}
                    />
                    {taken ? (
                      <b>
                        {t('Already linked to')} {line.linked_card}
                      </b>
                    ) : same ? (
                      <b>{t('Linked to this request')}</b>
                    ) : (
                      active && (
                        <button
                          type="button"
                          disabled={blocked}
                          onClick={() =>
                            link({
                              order_id: line.order_id,
                              revision: line.revision,
                              line_id: line.line_id,
                            })
                          }
                        >
                          {refill.state === 'requested'
                            ? t('Link this line and mark reordered')
                            : t('Update link to this line')}
                        </button>
                      )
                    )}
                  </article>
                );
              })}
              <LeanPager
                size={8}
                offset={offset}
                next={query.data.next_offset}
                onPage={setOffset}
              />
              <button type="button" onClick={query.reload}>
                {t('Refresh open orders')}
              </button>
            </>
          )}
        </section>
      )}
    </div>
  );
}
