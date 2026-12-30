import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, FolderOpen, History, Search, X } from 'lucide-react';
import {
  matchesLink,
  matchesProperty,
  placementLabels,
  propertyLabel,
  propertyStatus,
  relationshipLabel,
  sections,
  stamp,
  type VaultDetail,
  type VaultLink,
  type VaultProperty,
  type VaultSection,
  type VaultSubject,
} from './vaultDetail';
import type { VaultBrowserSession, VaultFile, VaultInspection } from './vaultSession';
import { menuKey } from './workspaceMenuKeys';
import { vaultTabTarget } from './vaultKeys';
import type { DrawingAuthority } from './drawingReviewClient';
import VaultDrawingComparison from './VaultDrawingComparison';

const names: Record<VaultSection, string> = {
  properties: 'Properties',
  uses: 'Uses',
  parents: 'Where used',
  items: 'Items',
  files: 'Files',
  versions: 'Versions',
};
const fileSize = (value: number) =>
  value >= 1048576
    ? (value / 1048576).toFixed(1) + ' MB'
    : value >= 1024
      ? (value / 1024).toFixed(1) + ' KB'
      : value + ' bytes';

function FileHistory({
  file,
  versions,
  detailsEnabled,
  historyLimited,
  session,
}: {
  file: VaultFile;
  versions: VaultFile[];
  detailsEnabled: boolean;
  historyLimited?: boolean;
  session: VaultBrowserSession;
}) {
  return (
    <>
      <dl className="vault-fields">
        <dt>Access</dt>
        <dd>{file.checkedOut ? 'Checked out' : 'Checked in'}</dd>
        <dt>File size</dt>
        <dd>{fileSize(file.size)}</dd>
        <dt>Vault folder</dt>
        <dd>
          <button className="vault-link" onClick={() => void session.folder(file.folderId)}>
            <FolderOpen size={16} />
            {file.folder}
          </button>
        </dd>
      </dl>
      <h3>
        <History size={16} />
        Version history
      </h3>
      {historyLimited && (
        <p className="vault-context">
          History is limited. Up to 250 visible versions are shown, including version {file.version}
          .
        </p>
      )}
      <ol className="vault-history">
        {versions.map((item) => {
          const label = (
            <>
              <strong>v{item.version}</strong>
              <span>{item.revision ? 'Rev ' + item.revision : 'No revision'}</span>
              <span>{item.state?.trim() || 'Unknown lifecycle'}</span>
            </>
          );
          return (
            <li key={item.id}>
              {detailsEnabled ? (
                <button
                  className="vault-link"
                  aria-label={'Inspect version ' + item.version}
                  onClick={() => void session.openVersion(item)}
                >
                  {label}
                  <ChevronRight size={15} />
                </button>
              ) : (
                <div className="vault-version">{label}</div>
              )}
              <small>{[item.author, stamp(item.checkedIn)].filter(Boolean).join(' · ')}</small>
              {item.description && (
                <p>
                  <small>Check-in comment · </small>
                  {item.description}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {!detailsEnabled && versions.length === 250 && <p>Showing up to 250 visible versions.</p>}
    </>
  );
}

function Properties({ rows }: { rows: VaultProperty[] }) {
  return (
    <dl className="vault-properties">
      {rows.map((row, index) => (
        <div key={row.id + '-' + index}>
          <dt>
            {row.name}
            <small>{propertyLabel(row)}</small>
          </dt>
          <dd>
            {row.value}
            {row.status === 'truncated' ? (
              <small>{propertyStatus[row.status]}</small>
            ) : (
              row.status !== 'value' && <span>{propertyStatus[row.status]}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Relationships({ rows, session }: { rows: VaultLink[]; session: VaultBrowserSession }) {
  return (
    <ol className="vault-relations">
      {rows.map((row, index) => {
        const { subject } = row;
        const placement = placementLabels(row);
        return (
          <li key={(subject?.id ?? 'component') + '-' + index}>
            {subject ? (
              <>
                <button
                  className="vault-link"
                  aria-label={[
                    subject.name,
                    'Revision ' + (subject.revision || '—'),
                    'Version ' + subject.version,
                    row.position !== undefined && 'Position ' + row.position,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  onClick={() => void session.follow(row)}
                >
                  {subject.name}
                  <ChevronRight size={15} />
                </button>
                <p>{relationshipLabel(row)}</p>
                {subject.title && <p>{subject.title}</p>}
                {subject.description && (
                  <p>
                    {subject.kind === 'file' && <small>Check-in comment · </small>}
                    {subject.description}
                  </p>
                )}
              </>
            ) : (
              <>
                <strong className="vault-component-name">{row.componentName}</strong>
                <p>{relationshipLabel(row)}</p>
              </>
            )}
            <div className="vault-placement">
              {placement.position && <span>{placement.position}</span>}
              {placement.quantity && <span>{placement.quantity}</span>}
              {placement.inclusion && <strong>{placement.inclusion}</strong>}
              {placement.reference && <span>{placement.reference}</span>}
            </div>
            {!!row.properties?.length && <Properties rows={row.properties} />}
          </li>
        );
      })}
    </ol>
  );
}

function SubjectFields({ subject }: { subject: VaultSubject }) {
  const fields = [
    [subject.kind === 'file' ? 'Check-in comment' : 'Description', subject.description],
    ['Category', subject.category],
    ['Unit', subject.unit],
    ['Author', subject.author],
    ['Modified', subject.modified && stamp(subject.modified)],
  ].filter(([, value]) => value);
  if (!fields.length) return null;
  return (
    <dl className="vault-fields">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const coverageText = {
  partial: 'Partial results. Vault could not confirm all the requested information.',
  withheld: 'Access to this section is restricted for this sign-in.',
  unavailable: 'Vault could not load this section.',
};

function DetailRows({
  detail,
  previous,
  busy,
  session,
  initialFilter,
  rememberFilter,
}: {
  detail: VaultDetail;
  previous?: VaultInspection['trail'][number];
  busy: boolean;
  session: VaultBrowserSession;
  initialFilter?: string;
  rememberFilter: (value: string) => void;
}) {
  const [filter, applyFilter] = useState(initialFilter ?? '');
  function setFilter(value: string) {
    applyFilter(value);
    rememberFilter(value);
  }
  const input = useRef<HTMLInputElement>(null);
  const { subject, section, more } = detail;
  const properties = section === 'properties';
  const term = filter.trim().toLowerCase();
  const fields = term
    ? detail.properties.filter((row) => matchesProperty(row, term))
    : detail.properties;
  const links = term ? detail.links.filter((row) => matchesLink(row, term)) : detail.links;
  const count = fields.length + links.length;
  const total = detail.properties.length + detail.links.length;
  const item = subject.kind === 'item';
  const itemBom = item && section === 'uses';
  // A verified current Where used link conflicts with an empty reverse
  // read. Never infer a placement from that trail or warn about saved history.
  const missingLink =
    itemBom &&
    detail.view === 'current' &&
    !more &&
    (detail.coverage === 'complete' || detail.coverage === 'partial') &&
    previous?.target.kind === 'item' &&
    previous.target.section === 'parents' &&
    previous.resolvedView === 'current' &&
    !detail.links.some(
      ({ subject: child }) =>
        child?.id === previous.target.id &&
        child.master === previous.target.master &&
        child.version === previous.target.version,
    );
  const coverage = missingLink ? 'partial' : detail.coverage;
  const label = properties ? 'properties' : itemBom ? 'components' : 'links';
  const empty = {
    properties: 'properties',
    uses: detail.assignedOnly
      ? 'assigned child Items'
      : item
        ? 'direct BOM components'
        : 'direct file links',
    parents: 'direct parents',
    items: 'linked items',
    files: 'linked files',
    versions: 'item versions',
  };
  return (
    <>
      {properties && (coverage === 'complete' || coverage === 'partial') && (
        <SubjectFields subject={subject} />
      )}
      {(coverage === 'complete' || coverage === 'partial') &&
        (detail.view ? (
          <p className="vault-context">
            {detail.view === 'current'
              ? 'Current Vault relationships can include work in progress.'
              : detail.view === 'earlier'
                ? 'Earlier version · Showing relationships as saved when this revision was created.'
                : 'As saved when this revision was created.'}
            {itemBom && ' Verify the production BOM separately.'}
          </p>
        ) : (
          section === 'uses' && (
            <p className="vault-context">
              {detail.assignedOnly
                ? 'This older reader shows only components linked to Vault Items. Other components may exist.'
                : item
                  ? 'Direct BOM components of this saved revision. Verify the production BOM separately.'
                  : 'Direct links from this file version, including dependencies and attachments.'}
            </p>
          )
        ))}
      {!detail.view &&
        section === 'parents' &&
        (coverage === 'complete' || coverage === 'partial') && (
          <p className="vault-context">
            Direct parents that use this {item ? 'item revision' : 'file version'}.
          </p>
        )}
      {coverage !== 'complete' && (
        <div className="vault-coverage" role="status">
          {missingLink ? (
            <>
              Vault could not confirm the link from Where used in this BOM. Check the current
              revision in Vault.
            </>
          ) : coverage === 'partial' &&
            itemBom &&
            detail.links.some((row) => row.relation === 'Direct BOM link') ? (
            <>
              Vault returned direct Item links only. Verify the full BOM in Vault before using these
              quantities.
            </>
          ) : coverage === 'partial' && section === 'items' ? (
            <>
              Partial results for file version {subject.version}. An Item may link to a different
              version, or its link may be unavailable. Search Items by number to check.
            </>
          ) : (
            coverageText[coverage]
          )}
          {coverage === 'unavailable' && (
            <button className="vault-link" onClick={() => void session.section(section)}>
              Try again
            </button>
          )}
        </div>
      )}
      {total > 0 && (
        <div className="vault-filter">
          <label className="vault-search">
            <Search size={15} />
            <input
              ref={input}
              type="search"
              aria-keyshortcuts="Control+f"
              title="Find in the loaded rows (Ctrl+F). Press Escape to clear the filter."
              autoComplete="off"
              spellCheck={false}
              aria-label={'Filter loaded ' + label}
              placeholder={'Filter loaded ' + label}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && filter) {
                  e.preventDefault();
                  setFilter('');
                }
              }}
            />
            {filter && (
              <button
                aria-label="Clear filter"
                onClick={() => {
                  setFilter('');
                  input.current?.focus();
                }}
              >
                <X size={15} />
              </button>
            )}
          </label>
          <small role="status">
            {term && count + ' of '}
            {total} loaded{more && ' · More available'}
          </small>
        </div>
      )}
      {count === 0 && total > 0 && <p role="status">No matches in loaded {label}.</p>}
      {!total && !more && coverage === 'complete' && (
        <p role="status" className="vault-context">
          No {empty[section]} visible for this sign-in.
        </p>
      )}
      {item && section === 'uses' && !total && !more && coverage === 'complete' && (
        <p className="vault-context">
          For CAD references, open Files, select an assembly and choose Uses.
        </p>
      )}
      {fields.length > 0 && <Properties rows={fields} />}
      {links.length > 0 && <Relationships rows={links} session={session} />}
      {more && (
        <div className="vault-more">
          <button disabled={busy} onClick={() => void session.moreDetails()}>
            {busy ? 'Reading Vault…' : 'Show more ' + label}
          </button>
        </div>
      )}
    </>
  );
}

export default function VaultInspector({
  owner,
  inspection,
  detailsEnabled,
  versions,
  session,
  busy,
}: {
  owner: DrawingAuthority;
  inspection: VaultInspection;
  detailsEnabled: boolean;
  versions?: VaultFile[];
  session: VaultBrowserSession;
  busy: boolean;
}) {
  const { target, trail, detail } = inspection;
  const [comparison, setComparison] = useState<{ master: string; part: string }>();
  const { kind, id, section } = target;
  const tabs: readonly VaultSection[] = detailsEnabled ? sections[kind] : ['versions'];
  const group = useId();
  const tablist = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const file = versions?.find((entry) => entry.id === id);
  const subject = detail?.subject ?? file;
  // In a short single-pane window the result list is out of view. Keep the
  // selected name next to Back instead of letting it scroll off with the summary.
  const heading = subject && (
    <h2 key={subject.name} title={subject.name}>
      {subject.name}
    </h2>
  );
  useLayoutEffect(() => {
    // A minimize can arrive before the browser dispatches the last scroll.
    // Read the live position before the session masks and removes this panel.
    const capture = () => {
      if (document.hidden && area.current)
        session.rememberPosition(target, { top: area.current.scrollTop });
    };
    document.addEventListener('visibilitychange', capture, true);
    return () => document.removeEventListener('visibilitychange', capture, true);
  }, [session, target]);
  useLayoutEffect(() => {
    area.current?.scrollTo(0, inspection.restored?.top ?? 0);
    tablist.current
      ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
      ?.focus({ preventScroll: true });
  }, [kind, id, section, target.view, trail.length, inspection.restored?.top]);
  useEffect(() => {
    const navigate = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !area.current?.getClientRects().length) return;
      if (e.target instanceof Element && e.target.closest('dialog[open], [aria-modal=true]'))
        return;
      if (e.key === 'Escape') {
        e.preventDefault();
        session.closeDetail();
      } else if (e.altKey && e.key === 'ArrowLeft' && trail.length) {
        e.preventDefault();
        void session.back();
      }
    };
    window.addEventListener('keydown', navigate);
    return () => window.removeEventListener('keydown', navigate);
  }, [session, trail.length]);
  return (
    <aside className="vault-detail" aria-label={kind === 'file' ? 'File details' : 'Item details'}>
      <div className="vault-detail-heading">
        {heading}
        <strong>{kind === 'file' ? 'File details' : 'Item details'}</strong>
        {trail.length > 0 && (
          <button title="Back (Alt+Left)" onClick={() => void session.back()}>
            <ArrowLeft size={16} />
            Back
          </button>
        )}
        <button
          aria-label={'Close ' + kind + ' details'}
          title="Return to results (Esc)"
          onClick={session.closeDetail}
        >
          <X size={16} />
          Close
        </button>
      </div>
      <div
        className="vault-scroll"
        ref={area}
        onScroll={(e) => session.rememberPosition(target, { top: e.currentTarget.scrollTop })}
      >
        <div className="vault-summary">
          {subject ? (
            <>
              {heading}
              {detail?.subject.title && <p>{detail.subject.title}</p>}
              <div className="vault-meta">
                <span>Revision {subject.revision || '—'}</span>
                <span>Version {subject.version}</span>
                <small>Lifecycle · {subject.state?.trim() || 'Unknown'}</small>
              </div>
            </>
          ) : (
            <p role="status">Reading {kind} details…</p>
          )}
        </div>
        <div ref={tablist} className="vault-tabs" role="tablist" aria-label="Vault details">
          {tabs.map((tab, index) => (
            <button
              key={tab}
              role="tab"
              id={group + tab}
              tabIndex={tab === section ? 0 : -1}
              aria-selected={tab === section}
              aria-controls={group + 'panel'}
              onClick={() => void session.section(tab)}
              onKeyDown={(e) => {
                const next = vaultTabTarget(
                  menuKey(e.nativeEvent),
                  index,
                  tabs.length,
                  getComputedStyle(e.currentTarget).direction === 'rtl',
                );
                if (next === undefined) return;
                e.preventDefault();
                void session.section(tabs[next]);
              }}
            >
              {kind === 'item' && tab === 'uses' ? 'Uses (BOM)' : names[tab]}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={group + 'panel'}
          aria-labelledby={group + section}
          aria-busy={busy}
        >
          {target.view && detail?.view !== 'earlier' && (
            <div className="vault-mode vault-bom-view" role="group" aria-label="Vault BOM view">
              {(['current', 'saved'] as const).map((view) => (
                <button
                  key={view}
                  type="button"
                  aria-pressed={target.view === view}
                  disabled={busy}
                  onClick={() => void session.bomView(view)}
                >
                  {view === 'current' ? 'Current' : 'As saved'}
                </button>
              ))}
            </div>
          )}
          {versions && file && (
            <FileHistory
              file={file}
              versions={versions}
              detailsEnabled={detailsEnabled}
              historyLimited={inspection.historyLimited}
              session={session}
            />
          )}
          {versions && file && detailsEnabled && (
            <p className="vault-context">
              Open a version’s Properties to compare it with a Companion drawing.
            </p>
          )}
          {detail && kind === 'file' && section === 'properties' && (
            <VaultDrawingComparison
              key={id}
              detail={detail}
              owner={owner}
              session={session}
              initialPart={comparison?.master === target.master ? comparison.part : ''}
              remember={(part) => setComparison({ master: target.master, part })}
              busy={busy}
            />
          )}
          {detail && (
            <DetailRows
              key={kind + '-' + id + '-' + section + '-' + (detail.view ?? '')}
              initialFilter={inspection.restored?.filter}
              previous={trail.at(-1)}
              rememberFilter={(filter) => session.rememberPosition(target, { filter })}
              detail={detail}
              busy={busy}
              session={session}
            />
          )}
        </div>
      </div>
    </aside>
  );
}
