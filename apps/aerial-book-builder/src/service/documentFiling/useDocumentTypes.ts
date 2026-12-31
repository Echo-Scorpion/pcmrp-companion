import { useContext } from 'react';
import { UserAccessContext } from '../userAccess';
import { defaultTypes } from './filing';

export function useDocumentTypes() {
  return useContext(UserAccessContext)?.company_catalog?.document_types?.choices ?? defaultTypes;
}
