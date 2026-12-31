import { createContext, useContext } from 'react';
import { coreLabel } from '../../localization/core';
import { localeCodes, type InterfaceLocale } from '../../localization/locales';
import { common } from './common';
import { translationPackLabels } from './translationPack';
import { translationReview } from './translationReview';
import { authoring } from './authoring';
import { workflowMessages } from './workflowMessages';
import { batch } from './batch';
import { speech } from './speech';
import { publicControls } from './public';
import { phoneControls } from '../procedurePhone/labels';
import { recorderLabels } from '../procedureMediaStudio/recorderLabels';
import { bulkLabels } from '../skillsEvidence/bulkLabels';
import { witnessLabels } from '../skillsEvidence/witnessLabels';
import { policyLabels } from '../skillsMatrices/policyLabels';
import { trackingLabels } from '../procedureAccess/trackingLabels';
import { skillsMaterials } from '../skillsMaterials/labels';
import { skillsProgress } from '../skillsProgress/labels';
import { errors } from './errors';
import { kanban } from './kanban';
import { cardOptions } from './cardOptions';
import { reorderMail } from '../kanbanMail/labels';
import { skills } from './skills';
import { tasks } from './tasks';
import { procedures } from './procedures';
import { finder } from './finder';
import { ownership } from './ownership';
import { archiveLabels } from '../procedureArchive/labels';
import { orderLabels } from '../procedureLibrary/orderLabels';
import { approvalPdfLabels } from '../procedureApprovals/labels';
import { publication } from './publication';
import { siteTeamLabels } from '../procedureSites/teamLabels';
import { navigation } from './navigation';
import { signInLabels } from '../accountProfile/signInLabels';
import { mfaLabels } from '../accountProfile/mfaLabels';
import { phoneVoiceLabels } from '../procedureMediaStudio/phoneVoiceLabels';
import { accountLabels } from '../accountProfile/accountLabels';
import { personalLabels } from '../accountProfile/personalLabels';
import { entryLabels } from '../accountProfile/entryLabels';
import { visitorLabels } from '../postedGuides/labels';
import { shareLabels } from '../skillsStation/shareLabels';
import { procedureReaderLabels } from '../procedureSites/readerLabels';

import { typeLabels } from '../documentFiling/typeLabels';
import { authoringLabels } from '../procedureAuthoring/labels';
import { tagLabels } from '../sharedTags/labels';

export const spanish = {
  ...tagLabels,
  ...authoringLabels,
  ...typeLabels,
  ...authoring,
  ...speech,
  ...workflowMessages,
  ...batch,
  ...publicControls,
  ...phoneControls,
  ...recorderLabels,
  ...bulkLabels,
  ...witnessLabels,
  ...policyLabels,
  ...trackingLabels,
  ...skillsMaterials,
  ...skillsProgress,
  ...errors,
  ...kanban,
  ...cardOptions,
  ...reorderMail,
  ...skills,
  ...tasks,
  ...procedures,
  ...finder,
  ...ownership,
  ...archiveLabels,
  ...orderLabels,
  ...approvalPdfLabels,
  ...publication,
  ...siteTeamLabels,
  ...navigation,
  ...signInLabels,
  ...mfaLabels,
  ...phoneVoiceLabels,
  ...accountLabels,
  ...personalLabels,
  ...entryLabels,
  ...visitorLabels,
  ...shareLabels,
  ...procedureReaderLabels,
  ...translationPackLabels,
  ...translationReview,
  ...common,
} as const;
export type UiLanguage = InterfaceLocale;
export type UiKey = keyof typeof spanish;
export type UiText = (label: UiKey) => string;
const en: UiText = (label) => label;
const es: UiText = (label) => (Object.hasOwn(spanish, label) ? spanish[label] : label);
// Keep stable function identities. Asynchronous screens often use t as an
// effect dependency and must not reload when an unrelated field is edited.
const translators = new Map<UiLanguage, UiText>(
  localeCodes.map((code) => [
    code,
    code === 'es' ? es : code === 'en' ? en : (label: UiKey) => coreLabel(code, label),
  ]),
);

export function uiText(language: UiLanguage): UiText {
  return translators.get(language) ?? en;
}

export const UiLanguageContext = createContext<UiLanguage>('en');
export const useUiLanguage = () => useContext(UiLanguageContext);
export const useUiText = () => uiText(useUiLanguage());
