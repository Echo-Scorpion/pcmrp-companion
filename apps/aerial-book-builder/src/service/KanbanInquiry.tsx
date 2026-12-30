import { issueText } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useContext, useState } from 'react';
import { Copy, Mail } from 'lucide-react';
import { CompanyNavigation } from './companyLinks';
import { selectedMail, type MailCard } from './kanbanMail/presets';
import { canQuoteRefill, quoteNoticeText, type QuoteSession } from './kanbanQuoteCheck';
import {
  ClipboardUnavailable,
  copyInquiry,
  inquiryFields,
  inquiryNoteProblem,
  prepareInquiry,
  type InquiryField,
  type InquiryPreview,
} from './kanbanInquiryDraft';
import { LeanProblem } from './LeanShared';
import type { LeanOwner } from './leanClient';
import type { useLeanTask } from './leanHooks';
import { CompanyReorder } from './kanbanMail/CompanyReorder';
import type { Recorded } from './kanbanMail/company';

type Props = {
  owner: LeanOwner;
  row: MailCard;
  task: ReturnType<typeof useLeanTask>;
  placementDraft: string;
  reorder?: Recorded;
};
const labels = {
  to: 'To',
  cc: 'CC',
  bcc: 'BCC',
  subject: 'Subject',
  message: 'Message',
  draft: 'Email draft',
} as const;

export function KanbanInquiry(props: Props) {
  const t = useUiText();
  const navigation = useContext(CompanyNavigation);
  const { row, owner } = props;
  const requestKey = [row.card.card_id, row.version, row.refill?.request, row.refill?.event].join(
    '/',
  );
  const [record, setRecord] = useState<{ key: string; value: Recorded }>();
  if (navigation?.current !== 'kanban' || !canQuoteRefill(owner, navigation.session, row))
    return null;
  if (!selectedMail(row)?.email)
    return (
      <small>
        {t('No supplier email is saved on this card. Select suppliers in a quote draft.')}
      </small>
    );
  return (
    <Inquiry
      {...props}
      session={navigation.session}
      key={requestKey + '/' + row.mailChoice}
      reorder={record?.key === requestKey ? record.value : props.reorder}
      remember={(value) => setRecord({ key: requestKey, value })}
    />
  );
}

function Inquiry({
  owner,
  row,
  task,
  session,
  placementDraft,
  reorder,
  remember,
}: Props & { session: QuoteSession; remember: (value: Recorded) => void }) {
  const t = useUiText();
  const [preview, show] = useState<InquiryPreview>();
  const [note, change] = useState('');
  const [reviewed, approve] = useState(false);
  const [bcc, reveal] = useState(false);
  const [status, report] = useState('');
  const [error, warn] = useState('');
  const { card } = row;
  function clear() {
    show(undefined);
    change('');
    approve(false);
    reveal(false);
    report('');
    warn('');
  }
  function prepare() {
    if (task.busy) return;
    clear();
    report(t('Checking the refill, saved addresses and open orders…'));
    void task.run(async (signal) => {
      try {
        const result = await prepareInquiry(owner, session, row, signal);
        if (!signal.aborted) {
          show(result);
          report('');
        }
      } catch (reason) {
        if (!signal.aborted) {
          clear();
          warn(
            reason instanceof Error
              ? issueText(reason, t)
              : t('Refresh the card before preparing an inquiry.'),
          );
        }
      }
    });
  }
  const noteIssue = inquiryNoteProblem(note);
  const problem = noteIssue && t(noteIssue);
  const fields = preview && !problem ? inquiryFields(row, note) : undefined;
  function copy(field: InquiryField) {
    if (task.busy || !reviewed || !preview || !fields || (field === 'bcc' && !bcc)) return;
    warn('');
    report(t('Checking the current refill before copying…'));
    void task.run(async (signal) => {
      try {
        await copyInquiry({
          owner,
          session,
          row,
          preview,
          field,
          note,
          signal,
          writeText: (text) => navigator.clipboard.writeText(text),
        });
        if (!signal.aborted) {
          if (field === 'bcc') reveal(false);
          report(t(labels[field]) + (' ' + t('copied. Nothing was sent.')));
        }
      } catch (reason) {
        if (signal.aborted) return;
        if (reason instanceof ClipboardUnavailable) report('');
        else clear();
        warn(
          reason instanceof Error
            ? issueText(reason, t)
            : t('Refresh the card and review the inquiry again.'),
        );
      }
    });
  }
  function copyButton(field: InquiryField) {
    return (
      <button
        type="button"
        disabled={!reviewed || !fields || task.busy}
        onClick={() => copy(field)}
      >
        <Copy size={15} />
        {t('Copy')}{' '}
        {field === 'draft'
          ? t('email draft')
          : field === 'message'
            ? t('message')
            : field === 'subject'
              ? t('subject')
              : t(labels[field])}
      </button>
    );
  }
  function line(field: 'to' | 'cc' | 'bcc' | 'subject') {
    if (!preview?.fields[field]) return null;
    return (
      <div className="kb-copy">
        <label>
          {t(labels[field])}
          <input type="text" readOnly value={preview.fields[field]} />
        </label>
        {copyButton(field)}
      </div>
    );
  }
  if (!preview)
    return (
      <div className="lean-stack tight">
        <CompanyReorder
          previous={reorder}
          onRecord={remember}
          owner={owner}
          session={session}
          row={row}
          task={task}
          placementDraft={placementDraft}
        />
        <button type="button" disabled={task.busy} onClick={prepare}>
          <Mail size={16} />
          {t('Prepare supplier email')}
        </button>
        <small>
          {t('Review a price inquiry for')} {card.source}
          {t('. Copy it into your email app when ready.')}
        </small>
        {status && <small role="status">{status}</small>}
        <LeanProblem message={error} />
      </div>
    );
  return (
    <section className="lean-panel lean-stack tight" aria-label={t('Supplier email preview')}>
      <div className="lean-line">
        <h3>
          {t('Supplier inquiry ·')} {card.source}
        </h3>
        <button type="button" disabled={task.busy} onClick={clear}>
          {t('Close and clear')}
        </button>
      </div>
      <strong>
        {t('Requesting prices for')} {preview.quantity} {t('in stock units')}
      </strong>
      <p>{t('Review the addresses and message before copying. Nothing is sent or ordered.')}</p>
      {card.order_quantity && card.order_unit && (
        <small>
          {t('Full refill purchase ·')} {card.order_quantity} {card.order_unit}
          {t('. The inquiry uses the remaining stock units.')}
        </small>
      )}
      {!!placementDraft && (
        <p className="lean-caution">
          {t(
            'An unsaved placement is excluded. Record it on the card first if the bin has changed.',
          )}
        </p>
      )}
      {preview.warnings.map((warning, index) => (
        <p className="lean-caution" key={index}>
          {quoteNoticeText(warning, t)}
        </p>
      ))}
      <fieldset className="lean-stack tight" disabled={task.busy}>
        <label>
          {t('Note for supplier (optional)')}
          <textarea
            rows={2}
            value={note}
            maxLength={600}
            placeholder={t('Please confirm your earliest delivery date.')}
            onChange={(e) => {
              change(e.target.value);
              approve(false);
              report('');
              warn('');
            }}
          />
        </label>
        <small>
          {t(
            'Include only text for the supplier. Closing or refreshing clears the note here. Copies can remain in clipboard history.',
          )}
        </small>
        <LeanProblem message={problem ?? undefined} />
        <label>
          {t('Message preview')}
          <textarea rows={11} readOnly value={fields?.message ?? ''} />
        </label>
        <label className="lean-check">
          <input
            type="checkbox"
            checked={reviewed}
            disabled={!!problem}
            onChange={(e) => {
              approve(e.target.checked);
              report('');
              warn('');
            }}
          />
          {t('I checked the supplier, quantity, incoming orders and message.')}
        </label>
        <small>
          {t(
            'Paste each field into the matching place in your email app before copying the next one.',
          )}
        </small>
        {line('to')}
        {line('cc')}
        {preview.fields.bcc && (
          <>
            <div className="lean-actions">
              <button type="button" aria-expanded={bcc} onClick={() => reveal(!bcc)}>
                {bcc ? t('Hide BCC') : t('Show BCC')}
              </button>
              <small>{t('Keep these addresses private. Paste only into BCC.')}</small>
            </div>
            {bcc && line('bcc')}
          </>
        )}
        {line('subject')}
        <div className="lean-actions">
          {copyButton('message')}
          {copyButton('draft')}
        </div>
        <small>
          {t(
            'Copy email draft includes the subject and message together. Both message options omit all recipients.',
          )}
        </small>
      </fieldset>
      {status && <span role="status">{status}</span>}
      <LeanProblem message={error} />
    </section>
  );
}
