import { useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { CircleHelp, FilePlus2, RefreshCw, ScrollText } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { sameContext } from '../lib/remoteProtocol';
import type { InventorySession } from './inventorySession';
import type { SalesDetail, SalesReceipt } from './generated/types.gen';
import { UserAccessContext } from './userAccess';
import { LookupDialog } from './LookupDialog';
import { SalesDirectory } from './salesDirectory/Directory';
import type { CustomerFields } from './salesDirectory/selection';
import { SalesRegister } from './SalesRegister';
import SalesRecord from './SalesRecord';
import SalesEditor from './SalesEditor';
import SalesReports from './SalesReports';
import { SalesReview } from './SalesReview';
import type { SalesSession } from './salesClient';
import type { SalesIntent } from './salesState';
import './salesOrders.css';

type Tab = 'customers' | 'orders' | 'reports';
const tabs = [
  ['orders', 'Orders'],
  ['customers', 'Customers'],
  ['reports', 'Reports'],
] as const;

function SalesWorkspace({
  active,
  seller,
  onHelp,
}: {
  active: boolean;
  seller: SalesSession;
  onHelp?: () => void;
}) {
  const [tab, setTab] = useState<Tab>('orders');
  const [orderId, setOrderId] = useState<string>();
  const [editing, setEditing] = useState<{ original?: SalesDetail; customer?: CustomerFields }>();
  const [intent, setIntent] = useState<SalesIntent>();
  const [help, setHelp] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const listingSeller = useMemo(() => ({ ...seller, refresh }), [seller, refresh]);
  const [notice, setNotice] = useState('');
  const listing = !orderId && !editing;
  function select(next: Tab) {
    setOrderId(undefined);
    setTab(next);
    setNotice('');
  }
  function open(id: string) {
    setOrderId(id);
    setNotice('');
  }
  function saved(receipt: SalesReceipt) {
    setIntent(undefined);
    setEditing(undefined);
    if (!orderId || intent?.action === 'duplicate') setTab('orders');
    setOrderId(receipt.order_id);
    setRefresh((value) => value + 1);
    setNotice('Saved revision ' + receipt.revision + ' in Companion.');
  }
  return (
    <div className="sales-workspace" hidden={!active}>
      <PageHeader
        icon={ScrollText}
        title="Sales Orders"
        actions={
          <>
            {seller.supervisor && <span className="sales-role">Sales supervisor</span>}
            <button
              type="button"
              className="settings-button"
              onClick={() => (onHelp ? onHelp() : setHelp(true))}
            >
              <CircleHelp size={16} /> Order tips
            </button>
            {!editing && (
              <>
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => {
                    setRefresh((value) => value + 1);
                    setNotice('');
                  }}
                >
                  <RefreshCw size={15} /> Refresh
                </button>
                <button
                  type="button"
                  className="workspace-primary"
                  onClick={() => {
                    setNotice('');
                    setEditing({});
                  }}
                >
                  <FilePlus2 size={16} /> New draft
                </button>
              </>
            )}
          </>
        }
      />
      {!editing && (
        <nav className="sales-tabs" aria-label="Sales views">
          {tabs.map(([key, text]) => (
            <button
              key={key}
              type="button"
              aria-current={key === tab ? 'page' : undefined}
              onClick={() => select(key)}
            >
              {text}
            </button>
          ))}
        </nav>
      )}
      {notice && (
        <p role="status" className="sales-success">
          {notice}
        </p>
      )}
      {editing ? (
        <SalesEditor
          seller={seller}
          active={active}
          original={editing.original}
          customer={editing.customer}
          back={() => setEditing(undefined)}
          propose={setIntent}
        />
      ) : orderId ? (
        <SalesRecord
          key={orderId + '/' + refresh}
          orderId={orderId}
          seller={seller}
          active={active}
          propose={setIntent}
          edit={(original) => {
            setEditing({ original });
            setNotice('');
          }}
          back={() => select(tab)}
        />
      ) : null}
      <div className="sales-register" hidden={!listing}>
        {tab === 'customers' ? (
          <SalesDirectory
            seller={listingSeller}
            active={active && listing}
            start={(customer) => {
              setNotice('');
              setEditing({ customer });
            }}
          />
        ) : tab === 'orders' ? (
          <SalesRegister
            active={active && listing}
            seller={listingSeller}
            open={open}
            propose={setIntent}
          />
        ) : (
          <SalesReports
            seller={listingSeller}
            refresh={refresh}
            active={active && listing}
            open={open}
          />
        )}
      </div>
      {intent && (
        <SalesReview
          active={active}
          seller={seller}
          intent={intent}
          close={() => setIntent(undefined)}
          saved={saved}
        />
      )}
      {help && (
        <LookupDialog
          title="How sales orders work"
          active={active}
          closeLabel="Close help"
          onClose={() => setHelp(false)}
        >
          <div className="sales-modal">
            <h3>Find or start an order</h3>
            <p>
              Search Orders by customer, PO, part or serial. Open an imported order to copy open
              lines into a new draft. Use Customers to add accounts, contacts and destinations.
              Choose Find customer in a draft to copy a billing address, shipping address and
              contact. Saved orders keep their own copies.
            </p>
            <h3>Review a commitment</h3>
            <p>
              Enter a separate customer PO, addresses, terms and prices. Use the stock unit from
              Find. Set each customer request, your promise and the required planning date. A
              blanket needs dated releases before quantities enter planning.
            </p>
            <h3>Keep the balance current</h3>
            <p>
              Sales supervisors can confirm, amend, hold, release, record fulfillment or cancel with
              a reason. Check revision history to review prior dates. Use Reports to see the
              remaining quantities or print a schedule.
            </p>
            <p>
              All changes stay in Companion. These actions leave live MRP, pc/MRP records,
              inventory, invoices and accounting unchanged.
            </p>
          </div>
        </LookupDialog>
      )}
    </div>
  );
}

export default function SalesOrders({
  active,
  session,
  onHelp,
}: {
  active: boolean;
  session: InventorySession;
  onHelp?: () => void;
}) {
  const source = useSyncExternalStore(session.subscribe, session.getSource);
  const access = useContext(UserAccessContext);
  const [rejected, setRejected] = useState<string>();
  const actor = source?.context.actor_sid;
  const instance = source?.context.instance_id;
  const generation = source?.generation_id;
  const entitled =
    !!source &&
    !!access &&
    source.role === access.role &&
    sameContext(source.context, access.context) &&
    access.systems?.enabled.includes('sales');
  const supervisor = access?.systems?.supervised.includes('sales') === true;
  const accessKey = JSON.stringify([actor, instance, access?.role, access?.systems?.revision]);
  const seller = useMemo(
    () =>
      actor && instance && generation
        ? {
            context: { actor_sid: actor, instance_id: instance },
            generation,
            supervisor,
            onAccessLost: () => {
              setRejected(accessKey);
              void session.refreshAccess();
            },
          }
        : undefined,
    [actor, instance, generation, supervisor, session, accessKey],
  );

  if (!seller || !entitled || rejected === accessKey)
    return active ? (
      <p role="status" className="p-6 text-steel">
        {source
          ? 'Sales is unavailable for this sign-in. Check your access with an administrator.'
          : 'Connect to the shared service to view sales orders.'}
        {source && (
          <button
            className="settings-button"
            type="button"
            onClick={async () => {
              await session.refreshAccess();
              setRejected((previous) => (previous === accessKey ? undefined : previous));
            }}
          >
            Check access
          </button>
        )}
      </p>
    ) : null;
  return (
    <SalesWorkspace
      key={JSON.stringify([seller.context, supervisor])}
      seller={seller}
      active={active}
      onHelp={onHelp}
    />
  );
}
