import { useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { sidecarCall } from './useSidecar';
import { loadUserPrintSettings, migrateLocalPrintSettingsToUser } from './usePrintSettings';
import type { UserProfile } from '../types';

import { CORE_HOME, CORE_NAVIGATION, resolveCorePath } from '../lib/coreNavigation';

/**
 * Hook that routes the user to their default module after user selection.
 *
 * Behavior:
 * - On user selection (currentUser transitions from null to a user),
 *   navigate to their default_module route.
 * - "last_used" reads from user preferences JSONB and navigates there.
 * - Invalid/unknown default_module falls back to Book Builder.
 * - Does NOT re-route on every render, only on user selection.
 *
 * Also tracks last-used path and persists it to user preferences
 * for the "Last Used" feature.
 */
export function useDefaultModuleRouting(currentUser: UserProfile | null) {
  const navigate = useNavigate();
  const location = useLocation();
  const prevUserRef = useRef<string | null>(null);
  const hasRouted = useRef(false);

  // Route to default module when user is selected
  useEffect(() => {
    if (!currentUser) {
      prevUserRef.current = null;
      hasRouted.current = false;
      return;
    }

    // Only act on user transition (null -> user or different user)
    if (prevUserRef.current === currentUser.id) return;
    prevUserRef.current = currentUser.id;

    // E11-S4: Sync print settings on user selection
    migrateLocalPrintSettingsToUser(currentUser.id)
      .then(() => loadUserPrintSettings(currentUser.id))
      .catch(() => {
        /* best-effort sync */
      });

    const defaultModule = currentUser.default_module;

    if (!defaultModule || defaultModule === '') {
      // No default configured — user navigates freely, no redirect
      hasRouted.current = true;
      return;
    }

    if (defaultModule === 'last_used') {
      // Read last-used path from user preferences
      sidecarCall<Record<string, unknown>>('get_user_preferences', {
        user_id: currentUser.id,
      })
        .then((prefs) => {
          const lastPath = prefs?.last_used_path;
          if (typeof lastPath === 'string' && lastPath.startsWith('/') && lastPath !== '/') {
            navigate(resolveCorePath(lastPath), { replace: true });
          }
          // If no last-used path, stay on current page (don't redirect to "/")
        })
        .catch(() => {
          // PG unavailable or IPC error — stay on current page, don't redirect
        })
        .finally(() => {
          hasRouted.current = true;
        });
      return;
    }

    const route =
      CORE_NAVIGATION.find((item) => item.id === defaultModule.toLowerCase())?.path ?? CORE_HOME;
    navigate(route, { replace: true });
    hasRouted.current = true;
  }, [currentUser, navigate]);

  // Persist last-used path to user preferences (debounced)
  useEffect(() => {
    if (!currentUser || !hasRouted.current) return;
    // Don't save the root path or paths that are just redirects
    const path = location.pathname;
    if (!CORE_NAVIGATION.some((item) => item.path === path)) return;

    const timer = setTimeout(() => {
      sidecarCall('update_user_preferences', {
        user_id: currentUser.id,
        key: 'last_used_path',
        value: path,
      }).catch(() => {
        // Best-effort persistence
      });
    }, 1000);

    return () => clearTimeout(timer);
  }, [currentUser, location.pathname]);
}
