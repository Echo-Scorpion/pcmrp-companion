import { DocumentInput } from './controlledMedia/DocumentInput';
import { useUiText } from './interfaceLanguage';
import { photoData } from './leanPhoto';
import { useSessionWork, useWorkConfirmation } from './sessionWork';
import { PageHelp } from './guides/PageHelp';
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useLeanPaper } from './useLeanPaper';
import { CircleHelp, ChevronLeft, ChevronRight, Printer, RefreshCw, ImagePlus } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import type { LeanPhoto, UserAccessResponse } from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import type { LeanOwner } from './leanClient';
import { LeanCommands } from './leanCommands';
import { LeanDraftContext, LeanDraftCounts } from './leanDrafts';
import { LeanRecovery } from './LeanRecovery';
import { useLeanTask, type LeanPageProps } from './leanHooks';
import { UserAccessContext } from './userAccess';
import './lean.css';

type Area = 'kanban' | 'procedures' | 'skills';
type Content = (owner: LeanOwner) => ReactNode;
type Visit = { active: boolean; scope: string; children: Content };

function accessKey(
  session: InventorySession,
  access: UserAccessResponse | null | undefined,
  system: Area,
) {
  const source = session.getSource();
  if (
    !source ||
    !access?.systems?.enabled.includes(system) ||
    !sameContext(source.context, access.context) ||
    source.role !== access.role
  )
    return null;
  return JSON.stringify([
    source.context.instance_id,
    source.context.actor_sid,
    access.role,
    system,
    access.systems.supervised.includes(system),
    system === 'kanban' && access.permissions.purchasing,
    access.systems.enabled.includes('procedures'),
    system !== 'procedures' && access.systems.supervised.includes('procedures'),
    system === 'procedures' && access.systems.enabled.includes('dispatch'),
    system === 'procedures' && access.systems.enabled.includes('documents'),
    system === 'procedures' && access.systems.supervised.includes('documents'),
    system === 'procedures' && access.systems.supervised.includes('dispatch'),
    system === 'kanban' && access.kanban_visibility,
    access.systems.enabled.includes('procedures') && access.instruction_visibility,
    system === 'procedures' && access.systems.enabled.includes('kanban'),
    system === 'procedures' && access.systems.supervised.includes('skills'),
  ]);
}

// Keep drafts above the active visit. Removing its subtree stops reads and prints,
// closes dialogs and forces fresh service checks before actions become available.
function DraftArea({
  active,
  scope,
  owner,
  system,
  children,
}: Visit & { owner: LeanOwner; system: Area }) {
  const parent = useContext(LeanDraftContext);
  const [values] = useState(() => new Map<string, unknown>());
  const [edits] = useState(() => new LeanDraftCounts());
  const { commands } = owner;
  const shared = parent?.commands === commands;
  useLayoutEffect(
    () => () => {
      values.clear();
      edits.clear();
      if (!shared) commands.clear();
    },
    [values, edits, commands, shared],
  );
  // A standalone card or skill may embed its instruction instead of opening a
  // separate workspace. Give that instruction its own scope in the same visit.
  const book = useMemo(
    () => ({
      scope: parent ? JSON.stringify([parent.scope, 'instruction', scope]) : scope,
      values: parent?.values ?? values,
      edits: parent?.edits ?? edits,
      commands,
    }),
    [parent, scope, values, edits, commands],
  );
  const visit = useMemo(() => ({ ...owner, scope: book.scope }), [owner, book.scope]);
  const recovery = useSyncExternalStore(commands.subscribe, commands.snapshot, commands.snapshot);
  const count = useSyncExternalStore(edits.subscribe, edits.snapshot, edits.snapshot);
  useSessionWork(system, 'draft', count);
  useSessionWork(system, !shared && recovery?.status === 'unconfirmed' ? 'pending' : null);
  if (!active) return null;
  return (
    <LeanDraftContext.Provider key={scope} value={book}>
      <div className="lean-area">
        {recovery ? <LeanRecovery owner={visit} recovery={recovery} /> : children(visit)}
      </div>
    </LeanDraftContext.Provider>
  );
}

function BoundArea({
  session,
  system,
  identity,
  access,
  active,
  scope,
  children,
}: Visit & {
  session: InventorySession;
  system: Area;
  identity: string;
  access: UserAccessResponse;
}) {
  const t = useUiText();
  const [lost, setLost] = useState(false);
  const parent = useContext(LeanDraftContext);
  const confirm = useWorkConfirmation();
  const [owner] = useState<LeanOwner>(() => ({
    commands: parent?.commands ?? new LeanCommands(() => confirm?.(system)),
    context: access.context,
    supervise: access.systems?.supervised.includes(system) === true,
    manageProcedures:
      access.role === 'Administrator' && access.systems?.supervised.includes('procedures') === true,
    purchasing: access.role === 'Administrator' || access.permissions.purchasing === true,
    procedures: access.systems?.enabled.includes('procedures') === true,
    documents: access.systems?.enabled.includes('documents') === true,
    superviseDocuments: access.systems?.supervised.includes('documents') === true,
    valid: () => accessKey(session, session.getSnapshot().access, system) === identity,
    lost: () => {
      parent?.values.clear();
      parent?.edits?.clear();
      parent?.commands?.clear();
      setLost(true);
      void session.refreshAccess();
    },
  }));
  if (lost && !active) return null;
  if (lost)
    return (
      <div role="alert" className="lean-area lean-locked">
        {t('Access changed. This view has been cleared.')}
        <button
          type="button"
          onClick={async () => {
            await session.refreshAccess();
            if (owner.valid()) setLost(false);
          }}
        >
          {t('Recheck access')}
        </button>
      </div>
    );
  return (
    <DraftArea active={active} scope={scope} owner={owner} system={system}>
      {children}
    </DraftArea>
  );
}

export function LeanGate({
  session,
  active,
  system,
  scope,
  children,
}: LeanPageProps & Visit & { system: Area }) {
  const t = useUiText();
  const source = useSyncExternalStore(session.subscribe, session.getSource, session.getSource);
  const access = useContext(UserAccessContext);
  const key = source && accessKey(session, access, system);
  if (!key && !active) return null;
  if (!key || !access)
    return (
      <p role="status" className="lean-area lean-locked">
        {source
          ? t('This page is unavailable for your account.')
          : t('Connect to the shared service to continue.')}
      </p>
    );
  return (
    <BoundArea
      key={key}
      session={session}
      system={system}
      identity={key}
      access={access}
      active={active}
      scope={scope}
    >
      {children}
    </BoundArea>
  );
}

export function LeanHeading({
  title,
  children,
  help,
  onHelp,
  back,
}: {
  title: string;
  children?: ReactNode;
  help?: ReactNode;
  onHelp?: () => void;
  back?: () => void;
}) {
  const t = useUiText();
  const [hint, setHint] = useState(false);
  return (
    <>
      <header className="lean-heading">
        {back && (
          <button type="button" onClick={back}>
            <ChevronLeft size={16} />
            {t('Back')}
          </button>
        )}
        <h2>{title}</h2>
        <PageHelp title={title} />
        {children}
        {help && (
          <button
            type="button"
            aria-expanded={onHelp ? undefined : hint}
            onClick={onHelp ?? (() => setHint(!hint))}
          >
            <CircleHelp size={16} />
            {t('Quick tip')}
          </button>
        )}
      </header>
      {hint && <div className="lean-note">{help}</div>}
    </>
  );
}

export function LeanLoading({ error, reload }: { error?: string; reload: () => void }) {
  const t = useUiText();
  return error ? (
    <div className="lean-problem" role="alert">
      {error}{' '}
      <button type="button" onClick={reload}>
        <RefreshCw size={16} />
        {t('Retry')}
      </button>
    </div>
  ) : (
    <p role="status" className="lean-note">
      {t('Loading…')}
    </p>
  );
}

export function LeanProblem({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="lean-problem">
      {message}
    </p>
  ) : null;
}

export function LeanPager({
  offset,
  next,
  size,
  onPage,
}: {
  offset: number;
  next: number | null;
  size: number;
  onPage: (offset: number) => void;
}) {
  const t = useUiText();
  if (!offset && next === null) return null;
  return (
    <div className="lean-actions lean-pager">
      <button type="button" disabled={!offset} onClick={() => onPage(Math.max(0, offset - size))}>
        <ChevronLeft size={15} />
        {t('Previous')}
      </button>
      <span>
        {t('Page')} {Math.floor(offset / size) + 1}
      </span>
      <button type="button" disabled={next === null} onClick={() => next !== null && onPage(next)}>
        {t('Next')}
        <ChevronRight size={15} />
      </button>
    </div>
  );
}

export function LeanQr({
  grid,
  label,
  language,
}: {
  grid: string[];
  label: string;
  language?: string;
}) {
  const d = grid
    .flatMap((line, y) =>
      Array.from(
        line.matchAll(/1+/g),
        ({ index, [0]: run }) =>
          'M' + (index + 4) + ' ' + (y + 4) + 'h' + run.length + 'v1h-' + run.length + 'z',
      ),
    )
    .join('');
  return (
    <svg
      className="lean-qr"
      lang={language}
      role="img"
      aria-label={label}
      viewBox={'0 0 ' + (grid.length + 8) + ' ' + (grid.length + 8)}
      shapeRendering="crispEdges"
    >
      <rect width="100%" height="100%" fill="#fff" />
      <path fill="#000" d={d} />
    </svg>
  );
}

export function LeanImage({ photo }: { photo: LeanPhoto }) {
  return <img alt={photo.alt} src={'data:' + photo.mime + ';base64,' + photo.data} />;
}

export function LeanPhotoInput({
  photo,
  change,
  reading,
  original = false,
  optionalCaption = false,
  labels,
}: {
  photo?: LeanPhoto | null;
  change: (value: LeanPhoto | null) => void;
  reading: (busy: boolean) => void;
  original?: boolean;
  optionalCaption?: boolean;
  labels?: { checkPhoto: string; caption: string; remove: string };
}) {
  const t = useUiText();
  const task = useLeanTask();
  return (
    <div className="lean-photo-field">
      <DocumentInput
        label={
          <span>
            <ImagePlus size={16} />{' '}
            {labels?.checkPhoto ?? (original ? t('Original evidence image') : t('Photo'))}
          </span>
        }
        accept="image/jpeg,image/png"
        disabled={task.busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            reading(true);
            void task
              .run(
                () => photoData(file, original),
                (value) => change({ ...value, alt: '' }),
              )
              .finally(() => reading(false));
          }
        }}
      />
      {task.busy && <span role="status">{t('Reading photo…')}</span>}
      <LeanProblem message={task.error} />
      {photo && (
        <>
          <LeanImage photo={photo} />
          <label>
            {labels?.caption ?? t('Image description')}
            <input
              required={!optionalCaption}
              maxLength={96}
              value={photo.alt}
              onChange={(e) => change({ ...photo, alt: e.target.value })}
            />
          </label>
          {optionalCaption && (
            <small>{t('Optional. A blank description uses the part description or number.')}</small>
          )}
          <button type="button" onClick={() => change(null)}>
            {labels?.remove ?? t('Remove photo')}
          </button>
        </>
      )}
    </div>
  );
}

export function LeanPrint({
  owner,
  children,
  verify,
  disabled,
  label,
}: {
  owner: LeanOwner;
  children: ReactNode;
  verify: (signal: AbortSignal) => Promise<void>;
  disabled?: boolean;
  label?: string;
}) {
  const t = useUiText();
  const task = useLeanTask();
  const { withPaper, portal } = useLeanPaper(owner);
  async function print(signal: AbortSignal) {
    await withPaper(children, verify, signal, async () => window.print());
  }
  return (
    <>
      <button
        type="button"
        className="lean-primary"
        disabled={disabled || task.busy}
        onClick={() => void task.run(print)}
      >
        <Printer size={16} />
        {task.busy ? t('Checking…') : (label ?? t('Print or save PDF'))}
      </button>
      <LeanProblem message={task.error} />
      {portal}
    </>
  );
}
