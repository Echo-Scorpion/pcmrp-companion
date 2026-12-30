import { useUiText } from './interfaceLanguage';
import { lazy, Suspense, useState, useLayoutEffect, useRef } from 'react';
import { CheckCheck, Moon, Plus, Settings2, Smartphone, Sun, Upload } from 'lucide-react';
import type { LeanVersion } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { cardScope, useLeanDraft } from './leanDrafts';
import type { KanbanLink, LeanPageProps, ProcedureLink, RefillLink } from './leanHooks';
import { LeanGate, LeanHeading } from './LeanShared';
import { BulkCards, CardEditor } from './KanbanAuthor';
import { KanbanDetail } from './KanbanDetail';
import { KanbanPrint } from './KanbanPrint';
import { KanbanLibrary } from './KanbanLibrary';
import { KanbanReviews, KanbanSettings, KanbanVersions } from './KanbanReview';
import { KanbanBulkEdit } from './KanbanBulkEdit';
import { KanbanPhone } from './KanbanPhone';
import type { Card, KanbanAccess, KanbanTarget, ReleasedCard } from './kanbanClient';
import './kanban.css';

const Procedures = lazy(() => import('./Procedures'));
type Props = LeanPageProps &
  KanbanLink & {
    onOpenPart?: (partNumber: string) => void;
    onOpenProcedure?: (link: ProcedureLink) => void;
    onSupply?: (link: RefillLink) => void;
  };
type Page =
  | { mode: 'list' }
  | {
      mode: 'edit';
      row?: ReleasedCard;
      copy?: Card;
      proposal?: { card: Card; base: string; submission: string };
    }
  | { mode: 'import' }
  | { mode: 'phone' }
  | { mode: 'reviews'; id?: string }
  | { mode: 'settings'; access: KanbanAccess }
  | { mode: 'versions'; id: string }
  | { mode: 'bulk'; selection: LeanVersion[] }
  | { mode: 'print'; selection: LeanVersion[] }
  | { mode: 'card'; id: string; scannedVersion?: string; target?: KanbanTarget }
  | { mode: 'sop'; link: ProcedureLink };

function CardBoard(props: Props & { owner: LeanOwner }) {
  const t = useUiText();
  const { owner, partNumber, cardId, cardVersion } = props;
  const initial: Page = cardId
    ? { mode: 'card', id: cardId, scannedVersion: cardVersion }
    : { mode: 'list' };
  const [page, setPage] = useLeanDraft<Page>(['page'], initial, (saved) =>
    saved.mode === 'list' ? initial : saved,
  );
  const [previous, setPrevious] = useLeanDraft<Page>(['previous'], { mode: 'list' });
  const [filteredPart, setFilteredPart] = useLeanDraft(['part'], partNumber);
  const [selection, setSelection] = useLeanDraft<LeanVersion[]>(['selection'], []);
  const [notice, setNotice] = useState('');
  const [filterKey, setFilterKey] = useLeanDraft(['filterKey'], 'initial');
  const [light, setLight] = useLeanDraft(['kanban-light'], false);
  const [access, setAccess] = useState<KanbanAccess | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = anchor.current?.closest('.lean-area');
    if (!area) return;
    area.scrollTop = 0;
    const heading = area.querySelector('h2');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }, [page.mode]);
  function go(next: Page) {
    setNotice('');
    setPrevious(page);
    setPage(next);
  }
  function saved(id: string | undefined, message: string, review = false) {
    setNotice(message);
    setSelection([]);
    if (review) {
      setPage({ mode: 'reviews' });
      return;
    }
    if (id) setPage({ mode: 'card', id });
    else {
      setPage({ mode: 'list' });
      setFilteredPart(undefined);
      setFilterKey('due-' + Date.now());
    }
  }
  function close() {
    setNotice('');
    setPage({ mode: 'list' });
  }
  const back = () => {
    setNotice('');
    setPage(previous);
  };
  function screen() {
    if (page.mode === 'phone' && owner.supervise)
      return <KanbanPhone owner={owner} close={close} />;
    if (page.mode === 'edit')
      return (
        <CardEditor
          owner={owner}
          row={page.row}
          copy={page.copy}
          proposal={page.proposal}
          partNumber={filteredPart}
          close={back}
          saved={saved}
        />
      );
    if (page.mode === 'import') return <BulkCards owner={owner} close={close} saved={saved} />;
    if (page.mode === 'bulk')
      return (
        <KanbanBulkEdit owner={owner} close={close} selection={page.selection} saved={saved} />
      );
    if (page.mode === 'settings')
      return (
        <KanbanSettings
          owner={owner}
          close={close}
          access={page.access}
          saved={() => {
            setNotice(t('Kanban settings saved. Existing printed labels keep their wording.'));
            setPage({ mode: 'list' });
          }}
        />
      );
    if (page.mode === 'reviews')
      return (
        <KanbanReviews
          owner={owner}
          close={close}
          id={page.id}
          notice={notice}
          open={(id) => go({ mode: 'card', id })}
          revise={(proposal) => go({ mode: 'edit', proposal })}
        />
      );
    if (page.mode === 'versions')
      return (
        <KanbanVersions
          owner={owner}
          id={page.id}
          close={() => go({ mode: 'card', id: page.id })}
          reviews={() => go({ mode: 'reviews', id: page.id })}
          copy={(card) => go({ mode: 'edit', copy: card })}
        />
      );
    if (page.mode === 'print')
      return (
        <KanbanPrint
          owner={owner}
          selection={page.selection}
          close={back}
          confirmed={() => {
            setSelection([]);
            setNotice(t('Label placement confirmed.'));
            setPage(previous);
          }}
        />
      );
    if (page.mode === 'sop')
      return (
        <Suspense fallback={<p role="status">{t('Opening procedure…')}</p>}>
          <Procedures session={props.session} active={props.active} {...page.link} onExit={back} />
        </Suspense>
      );
    if (page.mode === 'card')
      return (
        <KanbanDetail
          id={page.id}
          scannedVersion={page.scannedVersion}
          target={page.target}
          owner={owner}
          close={close}
          notice={notice}
          edit={(row) => go({ mode: 'edit', row })}
          duplicate={(row) => go({ mode: 'edit', copy: row.card })}
          history={(row) => go({ mode: 'versions', id: row.card.card_id })}
          print={(row) =>
            go({ mode: 'print', selection: [{ key: row.card.card_id, version: row.version }] })
          }
          onOpenProcedure={props.onOpenProcedure ?? ((link) => go({ mode: 'sop', link }))}
          onOpenPart={props.onOpenPart}
          onSupply={props.onSupply}
        />
      );
    return (
      <>
        <LeanHeading
          title={t('Kanban')}
          onHelp={props.onHelp}
          help={t(
            'Scan a code or enter the printed ID. Check the part and bin. Request a refill once, then confirm when stock is back. Select cards to print matching labels or export the list.',
          )}
        >
          <button
            type="button"
            title={t('Change only the Kanban workspace')}
            onClick={() => setLight(!light)}
          >
            {light ? <Moon size={16} /> : <Sun size={16} />}
            {light ? t('Dark view') : t('Light view')}
          </button>
          {owner.supervise && (
            <>
              {access?.can_configure && (
                <button type="button" onClick={() => go({ mode: 'settings', access })}>
                  <Settings2 size={16} />
                  {t('Kanban settings')}
                </button>
              )}
              {access && (
                <button type="button" onClick={() => go({ mode: 'reviews' })}>
                  <CheckCheck size={16} />
                  {t('Reviews')}
                </button>
              )}
              <button type="button" onClick={() => go({ mode: 'phone' })}>
                <Smartphone size={16} />
                {t('Edit on phone')}
              </button>
              <button type="button" onClick={() => go({ mode: 'import' })}>
                <Upload size={16} />
                {t('Import cards')}
              </button>
              <button type="button" className="lean-primary" onClick={() => go({ mode: 'edit' })}>
                <Plus size={16} />
                {t('New card')}
              </button>
            </>
          )}
        </LeanHeading>
        <KanbanLibrary
          owner={owner}
          access={setAccess}
          notice={notice}
          filterKey={filterKey}
          part={filteredPart}
          clearPart={() => setFilteredPart(undefined)}
          selection={selection}
          choose={setSelection}
          print={(items) => go({ mode: 'print', selection: items })}
          bulk={() => go({ mode: 'bulk', selection })}
          open={(id, scannedVersion, target) => go({ mode: 'card', id, scannedVersion, target })}
        />
      </>
    );
  }
  return (
    <div ref={anchor} className="kb-workspace" data-tone={light ? 'light' : 'workspace'}>
      {screen()}
    </div>
  );
}

export default function Kanban(props: Props) {
  return (
    <LeanGate {...props} system="kanban" scope={cardScope(props)}>
      {(owner) => <CardBoard {...props} owner={owner} />}
    </LeanGate>
  );
}
