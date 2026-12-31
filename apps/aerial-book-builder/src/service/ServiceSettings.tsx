import { useSyncExternalStore } from 'react';
import {
  Files,
  Factory,
  Inbox,
  Braces,
  PanelLeft,
  Printer,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Tags,
  UserRound,
  Users,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { sameContext } from '../lib/remoteProtocol';
import type { InventorySession } from './inventorySession';
import type { NavigationPreference } from './navigationPreference';
import { MenuDefaultSettings } from './MenuDefaultSettings';
import { MenuLayoutSettings } from './MenuLayoutSettings';
import { AccountProfile } from './accountProfile/AccountProfile';
import { InterfaceLanguageChoice } from './interfaceLanguage/InterfaceLanguageFrame';
import { useUiText } from './interfaceLanguage';
import { UserSettings } from './UserSettings';
import { CompanyDocumentTypes } from './documentFiling/CompanyDocumentTypes';
import { CompanyChoices } from './sharedTags/CompanyChoices';
import { CompanySystems } from './CompanySystemsPanel';
import { SuggestionsInbox } from './SuggestionsInbox';
import { useWorkMarkers } from './sessionWork';
import { hasPermission } from './userAccess';
import { PartTypesEditor } from './PartTypesEditor';
import type { PolicyCommands } from './policyCommands';
import { WorkstationPrintSettings } from './WorkstationPrintSettings';
import { IntegrationHelp } from './integrations/IntegrationHelp';
import './settings.css';

export type SettingsSection =
  | 'types'
  | 'tags'
  | 'document-types'
  | 'workstations'
  | 'printing'
  | 'navigation'
  | 'integrations'
  | 'users'
  | 'suggestions'
  | 'systems';

export function ServiceSettings({
  instanceId,
  navigation,
  session,
  commands,
  section,
  onSection,
  active,
  suggestionRevision,
  onOpenAccount,
  onAccountRemoved,
}: {
  instanceId: string;
  navigation: NavigationPreference;
  session: InventorySession;
  commands: PolicyCommands | null;
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  active: boolean;
  suggestionRevision: number;
  onOpenAccount?: () => void;
  onAccountRemoved?: () => Promise<void>;
}) {
  const t = useUiText();
  const { view, online, blocked, loading, access } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
  );
  const verified =
    !blocked &&
    !!view &&
    !!access &&
    sameContext(view.context, access.context) &&
    view.role === access.role;
  const canManageUsers = verified && hasPermission(view, access, 'manage_users');
  const adminAccess =
    verified && access.role === 'Administrator' && access.permissions.submit_suggestions === true;
  const canConfigureSystems =
    verified && online && !!access.systems && access.role === 'Administrator';
  const tagSettings =
    verified && online && access.role === 'Administrator' ? access.company_catalog?.tags : null;
  const documentTypes =
    verified && online && access.role === 'Administrator'
      ? access.company_catalog?.document_types
      : null;
  const workstations =
    verified && online && access.role === 'Administrator'
      ? access.company_catalog?.workstations
      : null;
  const shown =
    (section === 'workstations' && !workstations) ||
    (section === 'document-types' && !documentTypes) ||
    (section === 'tags' && !tagSettings) ||
    (section === 'systems' && !canConfigureSystems) ||
    (section === 'users' && !canManageUsers) ||
    (section === 'suggestions' && !adminAccess)
      ? 'types'
      : section;
  // Keep an edited section available to My account. Never mount other inactive panels
  // to collect work, and drop restricted panels immediately on loss of access.
  const markers = useWorkMarkers();
  const retained = (area: SettingsSection) =>
    markers.some((item) => item.area === area && item.state !== 'shared');
  return (
    <>
      <PageHeader
        icon={Settings}
        title={t('Settings')}
        actions={
          <>
            {onOpenAccount && (
              <button className="settings-button" onClick={onOpenAccount}>
                <UserRound size={15} /> {t('My account')}
              </button>
            )}
            {shown === 'types' && (
              <button
                className="settings-button"
                disabled={loading || blocked}
                onClick={() => void session.refresh()}
              >
                <RefreshCw size={15} /> {t('Refresh')}
              </button>
            )}
          </>
        }
      />
      <nav className="settings-sections" aria-label={t('Settings sections')}>
        <button
          aria-current={shown === 'types' ? 'page' : undefined}
          onClick={() => onSection('types')}
        >
          <Tags size={16} aria-hidden="true" /> {t('Part types')}
        </button>
        <button
          aria-current={shown === 'printing' ? 'page' : undefined}
          onClick={() => onSection('printing')}
        >
          <Printer size={16} aria-hidden="true" /> {t('Printing')}
        </button>
        <button
          aria-current={shown === 'navigation' ? 'page' : undefined}
          title={t('My navigation') + ' · ' + t('Interface language')}
          onClick={() => onSection('navigation')}
        >
          <PanelLeft size={16} aria-hidden="true" /> {t('Navigation')}
        </button>
        <button
          aria-current={shown === 'integrations' ? 'page' : undefined}
          onClick={() => onSection('integrations')}
        >
          <Braces size={16} aria-hidden="true" /> {t('Integration API')}
        </button>
        {workstations && (
          <button
            aria-current={shown === 'workstations' ? 'page' : undefined}
            onClick={() => onSection('workstations')}
          >
            <Factory size={16} aria-hidden />
            {t('Workstations')}
          </button>
        )}
        {documentTypes && (
          <button
            aria-current={shown === 'document-types' ? 'page' : undefined}
            onClick={() => onSection('document-types')}
          >
            <Files size={16} aria-hidden />
            {t('Document types')}
          </button>
        )}
        {tagSettings && (
          <button
            aria-current={shown === 'tags' ? 'page' : undefined}
            onClick={() => onSection('tags')}
          >
            <Tags size={16} aria-hidden />
            {t('Tags')}
          </button>
        )}
        {canConfigureSystems && (
          <button
            aria-current={shown === 'systems' ? 'page' : undefined}
            onClick={() => onSection('systems')}
          >
            <SlidersHorizontal size={16} aria-hidden="true" /> {t('Systems')}
          </button>
        )}
        {canManageUsers && (
          <button
            aria-current={shown === 'users' ? 'page' : undefined}
            onClick={() => onSection('users')}
          >
            <Users size={16} aria-hidden="true" /> {t('Users')}
          </button>
        )}
        {adminAccess && (
          <button
            aria-current={shown === 'suggestions' ? 'page' : undefined}
            onClick={() => onSection('suggestions')}
          >
            <Inbox size={16} aria-hidden="true" /> {t('Suggestions')}
          </button>
        )}
      </nav>
      <div className="settings-scroll" hidden={shown !== 'types'}>
        {blocked ? (
          <p role="alert">{t('Access to shared part types is unavailable for this sign-in.')}</p>
        ) : view ? (
          <PartTypesEditor
            key={view.context.actor_sid}
            current={view}
            online={online}
            commands={commands}
          />
        ) : (
          <p role="status">
            {loading
              ? t('Loading shared part types…')
              : t('Connect to the shared service to view part types.')}
          </p>
        )}
      </div>
      {shown === 'integrations' && (
        <div className="settings-scroll">
          <IntegrationHelp />
        </div>
      )}
      {(shown === 'navigation' || retained('navigation')) && (
        <div className="settings-scroll" hidden={shown !== 'navigation'}>
          <MenuLayoutSettings navigation={navigation} />
          <InterfaceLanguageChoice />
          {online && !blocked && access && navigation.layout && navigation.personal && (
            <MenuDefaultSettings
              key={access.context.instance_id + '/' + access.context.actor_sid}
              context={access.context}
              personal={navigation.personal}
              layout={navigation.layout}
              choose={navigation.choose}
              refreshAccess={session.refreshAccess}
            />
          )}
          {active && shown === 'navigation' && verified && online && onAccountRemoved && (
            <AccountProfile
              key={access.context.instance_id + '/' + access.context.actor_sid}
              context={access.context}
              administrator={access.role === 'Administrator'}
              onRemoved={onAccountRemoved}
            />
          )}
        </div>
      )}
      {(shown === 'workstations' || retained('workstations')) && workstations && access && (
        <div className="settings-scroll" hidden={shown !== 'workstations'}>
          <CompanyChoices
            key={access.context.instance_id + '/' + access.context.actor_sid}
            context={access.context}
            current={workstations}
            refresh={session.refreshAccess}
          />
        </div>
      )}
      {(shown === 'document-types' || retained('document-types')) && documentTypes && access && (
        <div className="settings-scroll" hidden={shown !== 'document-types'}>
          <CompanyDocumentTypes
            key={access.context.instance_id + '/' + access.context.actor_sid}
            context={access.context}
            current={documentTypes}
            refresh={session.refreshAccess}
          />
        </div>
      )}
      {(shown === 'tags' || retained('tags')) && tagSettings && access && (
        <div className="settings-scroll" hidden={shown !== 'tags'}>
          <CompanyChoices
            key={access.context.instance_id + '/' + access.context.actor_sid}
            context={access.context}
            current={tagSettings}
            refresh={session.refreshAccess}
          />
        </div>
      )}
      {(shown === 'systems' || retained('systems')) && canConfigureSystems && (
        <div className="settings-scroll" hidden={shown !== 'systems'}>
          <CompanySystems
            key={access.context.instance_id + '/' + access.context.actor_sid}
            context={access.context}
            onAccessChanged={session.refreshAccess}
          />
        </div>
      )}
      {(shown === 'users' || retained('users')) && canManageUsers && (
        <div className="settings-scroll" hidden={shown !== 'users'}>
          <UserSettings
            key={[view.context.instance_id, view.context.actor_sid].join('/')}
            active={active && shown === 'users'}
            context={view.context}
            supportsEmployeeAccounts={access?.supports_employee_accounts === true}
            supportsPurchasing={typeof access?.permissions.purchasing === 'boolean'}
            supportsPurchasePreparation={typeof access?.permissions.prepare_purchases === 'boolean'}
            supportsPurchaseLimits={access?.supports_purchase_limits === true}
            supportsBomRelease={typeof access?.permissions.release_boms === 'boolean'}
            supportsBomDrafts={typeof access?.permissions.edit_bom_drafts === 'boolean'}
            supportsSuggestions={typeof access?.permissions.submit_suggestions === 'boolean'}
            onAccessChanged={session.refreshAccess}
          />
        </div>
      )}
      {(shown === 'printing' || retained('printing')) && (
        <div className="settings-scroll" hidden={shown !== 'printing'}>
          <WorkstationPrintSettings
            key={blocked ? 'blocked' : view?.context.actor_sid}
            instanceId={instanceId}
          />
        </div>
      )}
      {((active && shown === 'suggestions') || retained('suggestions')) && adminAccess && (
        <div className="settings-scroll" hidden={shown !== 'suggestions'}>
          <SuggestionsInbox
            key={[access.context.instance_id, access.context.actor_sid].join('/')}
            submissionRevision={suggestionRevision}
            context={access.context}
            onAccessChanged={session.refreshAccess}
          />
        </div>
      )}
    </>
  );
}
