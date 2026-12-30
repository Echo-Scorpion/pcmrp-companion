import { createContext, useContext, useState, useCallback, useMemo } from 'react';
import type { UserProfile } from '../types';

const STORAGE_KEY = 'pcmrp-current-user';
const REMEMBER_KEY = 'pcmrp-remember-user';

export interface CurrentUserContextValue {
  /** Currently selected user, or null if picker needs to show */
  currentUser: UserProfile | null;
  /** Whether "remember me" is active */
  rememberMe: boolean;
  /** Select a user (stores in localStorage) */
  selectUser: (user: UserProfile, remember: boolean) => void;
  /** Switch user — clears current selection so picker shows again */
  switchUser: () => void;
}

export const CurrentUserContext = createContext<CurrentUserContextValue | null>(null);

export function useCurrentUser(): CurrentUserContextValue {
  const ctx = useContext(CurrentUserContext);
  if (!ctx) throw new Error('useCurrentUser must be used within a CurrentUserProvider');
  return ctx;
}

/** Read stored user from localStorage (returns null if not remembered or invalid) */
export function getStoredUser(): { user: UserProfile; rememberMe: boolean } | null {
  try {
    const remembered = localStorage.getItem(REMEMBER_KEY);
    if (remembered !== 'true') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const user = JSON.parse(raw) as UserProfile;
    if (user.id && user.display_name && user.is_active) {
      return { user, rememberMe: true };
    }
  } catch {
    /* corrupted data */
  }
  return null;
}

/** Hook to manage current user state — used by AppLayout to provide context */
export function useCurrentUserState() {
  const stored = getStoredUser();
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(stored?.user ?? null);
  const [rememberMe, setRememberMe] = useState(stored?.rememberMe ?? false);

  const selectUser = useCallback((user: UserProfile, remember: boolean) => {
    setCurrentUser(user);
    setRememberMe(remember);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
    if (remember) {
      localStorage.setItem(REMEMBER_KEY, 'true');
    } else {
      localStorage.removeItem(REMEMBER_KEY);
    }
  }, []);

  const switchUser = useCallback(() => {
    setCurrentUser(null);
    setRememberMe(false);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(REMEMBER_KEY);
  }, []);

  return useMemo(
    () => ({ currentUser, rememberMe, selectUser, switchUser }),
    [currentUser, rememberMe, selectUser, switchUser],
  );
}
