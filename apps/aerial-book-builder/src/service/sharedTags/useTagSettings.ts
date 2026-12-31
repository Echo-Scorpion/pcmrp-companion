import { useContext } from 'react';
import { UserAccessContext } from '../userAccess';

export function useTagSettings() {
  return useContext(UserAccessContext)?.company_catalog?.tags;
}
