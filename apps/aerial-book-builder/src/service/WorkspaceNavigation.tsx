import { useUiLanguage, useUiText } from './interfaceLanguage';
import { languageDirection } from '../localization/locales';
import { InterfaceLanguageChoice } from './interfaceLanguage/InterfaceLanguageFrame';
import './interfaceLanguage/choice.css';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  Check,
  ChevronDown,
  ChevronRight,
  Package,
  Network,
  Settings,
} from 'lucide-react';
import utemLogo from '../assets/UTEM-Badge-Black.svg';
import { GuideDialog, HelpLauncher } from './guides/HelpLauncher';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import {
  bomMenu,
  flyoutSide,
  sidebarFor,
  visibleDepartments,
  type Department,
} from './workspaceMenu';
import { WorkspaceQuickAccess, type QuickActions } from './WorkspaceQuickAccess';
import type { NavigationPreference } from './navigationPreference';
import type { SystemId } from './companySystems';
import { isBomEditorPage, workflowLabels, type Workflow } from './workspacePages';
import { findTasks, searchHelp, type TaskSearch } from './workspaceTasks';
import {
  departmentIndex,
  menuIndex,
  menuKey,
  navigationCommand,
  outsideMenu,
} from './workspaceMenuKeys';
export type { Workflow } from './workspacePages';

type NavigationProps = {
  current: Workflow;
  onIntent: (page: Workflow) => void;
  onNavigate: (page: Workflow) => void;
};

const narrowScreen = '(max-width: 1099px)';

export function WorkspaceNavigation({
  current,
  navigation: { layout, choose },
  onIntent,
  onNavigate,
  enabledSystems,
  canGoBack,
  onBack,
  suggestions,
  quick,
  profile,
  version,
}: NavigationProps & {
  navigation: NavigationPreference;
  enabledSystems: readonly SystemId[];
  canGoBack: boolean;
  onBack: () => void;
  suggestions: ReactNode;
  quick?: QuickActions;
  profile?: string;
  version: ReactNode;
}) {
  const t = useUiText();
  const rtl = languageDirection(useUiLanguage()) === 'rtl';
  const departments = useMemo(() => visibleDepartments(enabledSystems), [enabledSystems]);
  const sideGroups = useMemo(() => sidebarFor(departments), [departments]);
  const directory = useMemo(
    () =>
      new Map<Workflow, string>([
        ...sideGroups.flatMap(({ label, pages }) =>
          pages.map(({ id }) => [id, label + ' ' + t(label)] as const),
        ),
        ['settings', 'Workspace ' + t('Workspace')],
      ]),
    [sideGroups, t],
  );
  const [expanded, setExpanded] = useState<Department['label'] | null>(null);
  if (expanded && !departments.some((group) => group.label === expanded)) setExpanded(null);
  const [smallScreen, setSmallScreen] = useState(() => matchMedia(narrowScreen).matches);
  const [drawer, setDrawer] = useState(false);
  // A compact rail has no search field. Finish a lookup in the existing
  // drawer before restoring the employee's collapsed preference.
  const narrow = smallScreen || (layout === 'compact' && drawer);
  const quickIdentity = quick
    ? JSON.stringify([
        quick.storage,
        quick.access.role,
        quick.access.permissions,
        quick.access.systems,
      ])
    : '';
  const [finder, setFinder] = useState<{ identity: string; query: string } | null>(null);
  if (finder && finder.identity !== quickIdentity) setFinder(null);
  const quickEnabled = !!quick;
  const requestQuick = useCallback(
    (initial: string | null) => {
      if (initial !== null) {
        setExpanded(null);
        setDrawer(false);
      }
      setFinder(initial === null ? null : { identity: quickIdentity, query: initial });
    },
    [quickIdentity],
  );
  const [focusRequest, setFocusRequest] = useState(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  const beforeSearch = useRef<HTMLElement | null>(null);
  const top = layout === 'top';
  const side = layout === 'side' || layout === 'compact';
  const compact = layout === 'compact' && !narrow;
  // Remounting the sidebar from Settings must not replay an earlier Ctrl+K.
  if (!side && focusRequest) setFocusRequest(0);

  const dismiss = useCallback(
    (returnToWork = !narrow) => {
      setDrawer(false);
      const previous = beforeSearch.current;
      beforeSearch.current = null;
      // Escape returns to the drawer toggle. A dialog opened from the drawer
      // needs the original field as its opener before the drawer disappears.
      if (returnToWork && previous?.isConnected && previous.getClientRects().length)
        previous.focus({ preventScroll: true });
      else toggle.current?.focus();
    },
    [narrow],
  );
  useEffect(() => {
    const media = matchMedia(narrowScreen);
    const resize = () => {
      const inSidebar = !!nav.current?.querySelector('.workspace-sidebar:focus-within');
      setDrawer(inSidebar && (media.matches || layout === 'compact'));
      setSmallScreen(media.matches);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, [layout]);
  useEffect(() => {
    if (!side && !quickEnabled) return;
    const onKeys = (event: globalThis.KeyboardEvent) => {
      const command = navigationCommand(event, {
        side,
        quick: quickEnabled,
        drawer,
        modal: !!document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]'),
      });
      if (!command) return;
      event.preventDefault();
      if (command === 'dismiss') dismiss();
      else if (command === 'quick') {
        if (drawer) dismiss(true);
        requestQuick('');
      } else {
        const active = document.activeElement;
        if (active instanceof HTMLElement && !nav.current?.contains(active)) {
          beforeSearch.current = active === document.body ? null : active;
        }
        if (narrow) setDrawer(true);
        else if (compact) choose('side');
        setFocusRequest((n) => n + 1);
      }
    };
    window.addEventListener('keydown', onKeys);
    return () => window.removeEventListener('keydown', onKeys);
  }, [choose, compact, dismiss, drawer, narrow, side, quickEnabled, requestQuick]);
  useEffect(() => {
    if (!drawer) return;
    const outside = (event: Event) => {
      if (outsideMenu(nav.current, event.target as Node | null, event.type)) setDrawer(false);
    };
    document.addEventListener('focusin', outside);
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('focusin', outside);
      document.removeEventListener('pointerdown', outside);
    };
  }, [drawer]);
  const toggleLabel = narrow
    ? drawer
      ? t('Close side menu')
      : t('Open side menu')
    : compact
      ? t('Expand side menu')
      : t('Collapse side menu');
  const ToggleIcon = narrow ? Menu : compact ? PanelLeftOpen : PanelLeftClose;
  function navigate(page: Workflow) {
    setExpanded(null);
    setDrawer(false);
    beforeSearch.current = null;
    onNavigate(page);
  }
  const search: TaskSearch = {
    find: (query) =>
      quick
        ? findTasks(
            query,
            [...directory.keys()],
            quick.access,
            (page) => directory.get(page) ?? '',
            (id) => t(workflowLabels[id]),
            t,
          )
        : [],
    open: (task) => {
      beforeSearch.current = null;
      setExpanded(null);
      setDrawer(false);
      quick?.onTask(task);
    },
  };
  function moveDepartment(event: KeyboardEvent<HTMLDivElement>) {
    const button = event.target;
    if (!(button instanceof HTMLButtonElement) || !button.hasAttribute('data-menu-trigger')) return;
    const triggers = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-menu-trigger]'),
    );
    const next = departmentIndex(
      menuKey(event.nativeEvent),
      triggers.indexOf(button),
      triggers.length,
      rtl,
    );
    if (next === undefined) return;
    event.preventDefault();
    triggers[next].focus();
  }

  return (
    <nav
      ref={nav}
      className="workspace-nav"
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          outsideMenu(event.currentTarget, event.relatedTarget, event.type)
        )
          beforeSearch.current = null;
      }}
      data-extended={top && departments.length > 3 ? true : undefined}
      aria-label={t('Workflows')}
      data-navigation={side && narrow ? 'drawer' : (layout ?? 'pending')}
    >
      {side && (
        <button
          ref={toggle}
          type="button"
          className="workspace-layout"
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-expanded={narrow ? drawer : !compact}
          onClick={() => {
            if (narrow) {
              beforeSearch.current = null;
              setDrawer(!drawer);
              if (!drawer) setFocusRequest((n) => n + 1);
            } else choose(compact ? 'side' : 'compact');
          }}
        >
          <ToggleIcon size={18} aria-hidden />
        </button>
      )}
      <div className="workspace-brand">
        <img src={utemLogo} alt="UTEM" />
        <div className="workspace-product">
          <span>Companion</span>
          {version}
        </div>
      </div>
      <button
        type="button"
        className="workspace-nav-button workspace-back"
        aria-label={t('Back')}
        title={t('Back to previous screen')}
        disabled={!canGoBack}
        onClick={() => {
          setExpanded(null);
          setDrawer(false);
          onBack();
        }}
      >
        <ArrowLeft size={16} aria-hidden="true" />
        <span>{t('Back')}</span>
      </button>
      {top ? (
        <div className="workspace-tabs" onKeyDown={moveDepartment}>
          <button
            type="button"
            className="workspace-nav-button"
            data-menu-trigger
            aria-current={current === 'inventory' ? 'page' : undefined}
            onClick={() => navigate('inventory')}
          >
            <Package size={17} aria-hidden="true" /> {t('Inventory')}
          </button>
          {departments.map((department) => (
            <DepartmentNavigation
              key={department.label}
              department={department}
              rtl={rtl}
              current={current}
              expanded={expanded === department.label}
              onExpand={setExpanded}
              onIntent={onIntent}
              onNavigate={navigate}
            />
          ))}
        </div>
      ) : (
        side &&
        (!narrow || drawer) && (
          <WorkspaceSidebar
            identity={quickIdentity}
            search={quick ? search : undefined}
            legacyPurchasing={quick?.access.permissions.purchasing === undefined}
            onHelp={(query) => {
              if (beforeSearch.current || narrow) dismiss(true);
              searchHelp(query);
            }}
            help={
              !narrow && (
                <HelpLauncher
                  placement="sidebar"
                  className="workspace-side-link workspace-side-help"
                />
              )
            }
            groups={sideGroups}
            compact={compact}
            current={current}
            onIntent={onIntent}
            onNavigate={navigate}
            onFindRecord={
              quick
                ? (query) => {
                    if (beforeSearch.current || narrow) dismiss(true);
                    requestQuick(query);
                  }
                : undefined
            }
            onDismiss={dismiss}
            focusRequest={focusRequest}
          />
        )
      )}
      <div className="workspace-tools">
        {profile && <InterfaceLanguageChoice compact />}
        {quick && (
          <WorkspaceQuickAccess
            key={quickIdentity}
            {...quick}
            search={search}
            side={side}
            requested={finder?.identity === quickIdentity ? finder.query : null}
            current={current}
            onRequest={requestQuick}
          />
        )}
        {(!side || narrow) && <HelpLauncher />}
        {suggestions}
        <button
          type="button"
          className="workspace-nav-button workspace-settings-link"
          aria-label={t('Settings')}
          title={t('Settings')}
          aria-current={current === 'settings' ? 'page' : undefined}
          onClick={() => navigate('settings')}
        >
          <Settings size={17} aria-hidden="true" />
          <span>{t('Settings')}</span>
        </button>
      </div>
      <GuideDialog current={current} profile={profile} onShortcut={quick?.onShortcut} />
    </nav>
  );
}

function DepartmentNavigation({
  department,
  rtl,
  current,
  expanded,
  onExpand,
  onIntent,
  onNavigate,
}: NavigationProps & {
  department: Department;
  rtl: boolean;
  expanded: boolean;
  onExpand: (department: Department['label'] | null) => void;
}) {
  const t = useUiText();
  const popupId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef<number | null>(null);
  const { label, icon: Icon, pages } = department;
  const activePage =
    label === 'Engineering' && isBomEditorPage(current)
      ? { label: workflowLabels[current] }
      : pages.find((page) => page.id === current);
  const [bomOpen, setBomOpen] = useState(false);
  const [intent, setIntent] = useState<Workflow | null>(null);
  const [previousExpanded, setPreviousExpanded] = useState(expanded);
  if (expanded !== previousExpanded) {
    setPreviousExpanded(expanded);
    if (!expanded) {
      setBomOpen(false);
      setIntent(null);
    }
  }
  useEffect(() => {
    if (!expanded || !intent || intent === current) return;
    // Ignore a pointer crossing rows and rapid arrow-key navigation.
    const timer = setTimeout(() => onIntent(intent), 75);
    return () => clearTimeout(timer);
  }, [current, expanded, intent, onIntent]);
  function intentHandlers(page: Workflow) {
    const enter = () => {
      if (!isBomEditorPage(page)) setBomOpen(false);
      setIntent(page);
    };
    return {
      // Inline flyouts move their siblings under a stationary pointer as they
      // open. Never let that synthetic hover hide the keyboard's active row.
      onMouseEnter: () => {
        if (!bomItems.current?.contains(document.activeElement)) enter();
      },
      onFocus: enter,
      onMouseLeave: () => setIntent(null),
      onBlur: () => setIntent(null),
    };
  }
  const bomTrigger = useRef<HTMLButtonElement>(null);
  const bomItems = useRef<HTMLDivElement>(null);
  const subId = useId();
  const subFocus = useRef<'first' | 'parent' | null>(null);
  useLayoutEffect(() => {
    const menu = items.current;
    if (!expanded || !menu) return;
    function position() {
      if (!menu) return;
      menu.style.removeProperty('translate');
      const rect = menu.getBoundingClientRect();
      const clientWidth = Math.min(window.innerWidth, document.documentElement.clientWidth);
      const clientHeight = document.documentElement.clientHeight;
      const offset = Math.max(6 - rect.left, Math.min(0, clientWidth - rect.right - 6));
      if (offset) menu.style.translate = offset + 'px 0';
      const room = Math.max(64, clientHeight - rect.top - 8);
      menu.style.maxHeight = room + 'px';
      menu.style.overflowY =
        menu.scrollHeight > room || label !== 'Engineering' ? 'auto' : 'visible';
    }
    position();
    // The menu or its trigger can grow when the selected script's font
    // finishes loading, without a second viewport resize event.
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    if (container.current) observer.observe(container.current);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [expanded, pages, label, bomOpen, t]);

  useLayoutEffect(() => {
    const anchor = bomTrigger.current;
    const flyout = bomItems.current;
    if (!bomOpen || !anchor || !flyout) return;
    const position = () => {
      const viewport = document.documentElement;
      const anchorBox = anchor.getBoundingClientRect();
      const box = flyout.getBoundingClientRect();
      flyout.dataset.side = flyoutSide(
        { width: Math.min(window.innerWidth, viewport.clientWidth), height: viewport.clientHeight },
        anchorBox,
        box,
        rtl,
        items.current?.style.overflowY === 'auto',
      );
    };
    position();
    const observer = new ResizeObserver(() => {
      // Width is controlled by the parent after docking inline. Re-evaluate
      // only on a viewport change there to avoid alternating between sizes.
      if (flyout.dataset.side !== 'inline') position();
    });
    observer.observe(anchor);
    observer.observe(flyout);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [bomOpen, rtl, t]);
  useLayoutEffect(() => {
    // A narrow window puts the submenu inside the list. Move focus after
    // the list has settled so hiding its child cannot drop focus to the body.
    if (expanded) {
      if (bomOpen && subFocus.current === 'first')
        bomItems.current?.querySelector('button')?.focus();
      if (!bomOpen && subFocus.current === 'parent') bomTrigger.current?.focus();
    }
    subFocus.current = null;
  }, [bomOpen, expanded]);

  useLayoutEffect(() => {
    if (expanded && focusOnOpen.current !== null) {
      const topItems = items.current?.querySelectorAll<HTMLButtonElement>('button[data-top-item]');
      topItems?.[focusOnOpen.current]?.focus();
    }
    focusOnOpen.current = null;
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    const closeOutside = (event: Event) => {
      if (outsideMenu(container.current, event.target as Node | null, event.type)) onExpand(null);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [expanded, onExpand]);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    const key = menuKey(event.nativeEvent);
    if (!key) return;
    const fromSub = bomItems.current?.contains(event.target as Node);
    if (
      expanded &&
      bomOpen &&
      (key === 'Escape' || key === (rtl ? 'ArrowRight' : 'ArrowLeft')) &&
      (fromSub || event.target === bomTrigger.current)
    ) {
      event.preventDefault();
      event.stopPropagation();
      // Move focus while both controls are still mounted and visible. The
      // layout effect also restores it after the menu changes width.
      bomTrigger.current?.focus({ preventScroll: true });
      subFocus.current = 'parent';
      setBomOpen(false);
      return;
    }
    if (fromSub) {
      const children = Array.from(bomItems.current!.querySelectorAll('button'));
      const at = children.indexOf(event.target as HTMLButtonElement);
      const next = menuIndex(key, at, children.length);
      if (next !== undefined) {
        event.preventDefault();
        children[next].focus();
      }
      return;
    }
    if (event.target === bomTrigger.current && key === (rtl ? 'ArrowLeft' : 'ArrowRight')) {
      event.preventDefault();
      if (bomOpen) bomItems.current?.querySelector('button')?.focus();
      else {
        subFocus.current = 'first';
        setBomOpen(true);
      }
      return;
    }
    if (key === 'Escape' && expanded) {
      event.preventDefault();
      event.stopPropagation();
      trigger.current?.focus();
      onExpand(null);
      return;
    }
    const buttons = Array.from(
      items.current?.querySelectorAll<HTMLButtonElement>('button[data-top-item]') ?? [],
    );
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const next = menuIndex(key, index, pages.length);
    if (next === undefined) return;
    event.preventDefault();
    if (expanded) buttons[next]?.focus();
    else {
      focusOnOpen.current = next;
      onExpand(label);
    }
  }

  return (
    <div className="workspace-department" ref={container} onKeyDown={handleKey}>
      <button
        type="button"
        ref={trigger}
        className="workspace-nav-button"
        data-menu-trigger
        aria-keyshortcuts="ArrowDown ArrowUp"
        data-current={!!activePage}
        aria-current={activePage && !expanded ? 'true' : undefined}
        aria-description={activePage && t(activePage.label)}
        aria-expanded={expanded}
        aria-controls={popupId}
        onClick={() => onExpand(expanded ? null : label)}
      >
        <Icon size={17} aria-hidden="true" />
        {t(label)}
        <ChevronDown className="workspace-chevron" size={14} aria-hidden="true" />
      </button>
      <div id={popupId} className="workspace-dropdown" hidden={!expanded} ref={items}>
        {pages.map(({ id, label: pageLabel, icon: PageIcon }) =>
          id === 'bom-editor' ? (
            <div
              className="workspace-submenu"
              key={id}
              onMouseEnter={() => setBomOpen(true)}
              onMouseLeave={() => {
                if (!bomItems.current?.contains(document.activeElement)) setBomOpen(false);
              }}
            >
              <button
                type="button"
                data-top-item
                ref={bomTrigger}
                aria-expanded={expanded && bomOpen}
                aria-current={isBomEditorPage(current) && !bomOpen ? 'true' : undefined}
                aria-keyshortcuts={rtl ? 'ArrowLeft' : 'ArrowRight'}
                aria-controls={subId}
                onClick={(event) => {
                  if (!event.detail) {
                    if (bomOpen) bomItems.current?.querySelector('button')?.focus();
                    else subFocus.current = 'first';
                  }
                  setBomOpen(true);
                }}
              >
                <Network size={16} aria-hidden="true" /> {t('BOMs')}{' '}
                <ChevronRight className="workspace-current-check" size={14} aria-hidden="true" />
              </button>
              <div
                id={subId}
                ref={bomItems}
                className="workspace-dropdown workspace-flyout"
                hidden={!expanded || !bomOpen}
              >
                {bomMenu.map(([page, ItemIcon]) => {
                  return (
                    <button
                      key={page}
                      {...intentHandlers(page)}
                      type="button"
                      aria-current={current === page ? 'page' : undefined}
                      onClick={() => {
                        trigger.current?.focus();
                        onNavigate(page);
                      }}
                    >
                      <ItemIcon size={16} aria-hidden="true" /> {t(workflowLabels[page])}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <button
              key={id}
              data-top-item
              {...intentHandlers(id)}
              type="button"
              aria-current={id === current ? 'page' : undefined}
              onClick={() => {
                trigger.current?.focus();
                onNavigate(id);
              }}
            >
              <PageIcon size={16} aria-hidden="true" />
              {t(pageLabel)}
              {id === current && (
                <Check className="workspace-current-check" size={15} aria-hidden="true" />
              )}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
