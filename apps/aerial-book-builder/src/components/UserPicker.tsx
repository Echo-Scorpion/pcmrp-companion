import { useState, useEffect } from 'react';
import { sidecarCall } from '../hooks/useSidecar';
import type { UserProfile } from '../types';

const ROLE_COLORS: Record<UserProfile['role'], string> = {
  admin: 'bg-error/20 text-error',
  scheduler: 'bg-warning/20 text-warning',
  buyer: 'bg-sky/20 text-sky',
  engineer: 'bg-success/20 text-success',
};

interface UserPickerProps {
  onSelect: (user: UserProfile, rememberMe: boolean) => void;
}

/**
 * Full-screen user picker modal shown at app launch.
 * Displays active users as clickable cards with "Remember me" option.
 * Auto-selects if only one active user exists.
 */
export function UserPicker({ onSelect }: UserPickerProps) {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    sidecarCall<UserProfile[]>('list_users')
      .then(async (result) => {
        const active = result.filter((u) => u.is_active);

        // Bootstrap: auto-create default admin when no users exist
        if (active.length === 0) {
          try {
            const newUser = await sidecarCall<UserProfile>('add_user', {
              display_name: 'Admin',
              role: 'admin',
            });
            onSelect(newUser, false);
            // Show welcome toast after a short delay so AppLayout is mounted
            setTimeout(() => {
              window.dispatchEvent(
                new CustomEvent('show-toast', {
                  detail: {
                    type: 'info',
                    message:
                      'Welcome! Default admin profile created. Set up user profiles in Admin Panel > Users.',
                    duration: 8000,
                  },
                }),
              );
            }, 500);
            return;
          } catch {
            // PostgreSQL not available — continue as guest
            onSelect(
              { id: 'guest', display_name: 'Guest', role: 'admin', is_active: true } as UserProfile,
              false,
            );
            return;
          }
        }

        setUsers(active);
        setLoading(false);

        // Auto-select if only one user exists
        if (active.length === 1) {
          onSelect(active[0], false);
        }
      })
      .catch((err) => {
        setError(String(err));
        setLoading(false);
      });
  }, [onSelect]);

  if (loading) {
    return (
      <div className="fixed inset-0 bg-graphite z-50 flex items-center justify-center">
        <div className="text-steel text-sm">Loading users...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="fixed inset-0 bg-graphite z-50 flex items-center justify-center">
        <div className="text-center space-y-3">
          <p className="text-error text-sm">Failed to load users</p>
          <p className="text-off text-xs">{error}</p>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              onClick={() =>
                onSelect(
                  {
                    id: 'guest',
                    display_name: 'Guest',
                    role: 'admin',
                    is_active: true,
                  } as UserProfile,
                  false,
                )
              }
              className="px-4 py-2 text-sm bg-sky text-lift rounded cursor-pointer
                         hover:bg-sky/80 transition-colors duration-150"
            >
              Continue as Guest
            </button>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm bg-surface-3 text-lift rounded cursor-pointer
                         hover:bg-surface-4 transition-colors duration-150"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (users.length === 0) {
    return (
      <div className="fixed inset-0 bg-graphite z-50 flex items-center justify-center">
        <div className="text-center space-y-3">
          <p className="text-steel text-sm">No active users found</p>
          <p className="text-off text-xs">
            Create a user account in Admin Panel, or continue as a guest.
          </p>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              onClick={() => {
                // Auto-create a default admin user and continue
                sidecarCall<UserProfile>('add_user', {
                  display_name: 'Admin',
                  role: 'admin',
                })
                  .then((newUser) => {
                    onSelect(newUser, false);
                    setTimeout(() => {
                      window.dispatchEvent(
                        new CustomEvent('show-toast', {
                          detail: {
                            type: 'info',
                            message:
                              'Default admin profile created. Set up user profiles in Admin Panel > Users.',
                            duration: 8000,
                          },
                        }),
                      );
                    }, 500);
                  })
                  .catch(() => {
                    // PostgreSQL not available — fall through to guest
                    onSelect(
                      {
                        id: 'guest',
                        display_name: 'Guest',
                        role: 'admin',
                        is_active: true,
                      } as UserProfile,
                      false,
                    );
                  });
              }}
              className="px-4 py-2 text-sm bg-sky text-lift rounded cursor-pointer
                         hover:bg-sky/80 transition-colors duration-150"
            >
              Create Default Admin
            </button>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm bg-surface-3 text-lift rounded cursor-pointer
                         hover:bg-surface-4 transition-colors duration-150"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-graphite z-50 flex items-center justify-center">
      <div className="w-full max-w-lg px-6">
        <h1 className="text-xl font-semibold text-lift text-center mb-1">Who's using PCMRP?</h1>
        <p className="text-sm text-steel text-center mb-6">Select your profile to continue</p>

        {/* User cards grid */}
        <div className="grid grid-cols-2 gap-3 mb-6">
          {users.map((user) => (
            <button
              key={user.id}
              onClick={() => onSelect(user, rememberMe)}
              className="bg-surface-2 rounded-lg p-4 text-left cursor-pointer
                         hover:bg-surface-3 hover:ring-1 hover:ring-sky/50
                         transition-colors duration-150 group"
            >
              <div className="flex items-center gap-3">
                {/* Avatar circle with first letter */}
                <div
                  className="w-10 h-10 rounded-full bg-surface-4 flex items-center justify-center
                                text-lift font-semibold text-lg shrink-0
                                group-hover:bg-sky/20 transition-colors duration-150"
                >
                  {user.display_name.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-lift truncate">{user.display_name}</div>
                  <span
                    className={`inline-block px-2 py-0.5 text-xs font-semibold uppercase rounded mt-1 ${ROLE_COLORS[user.role]}`}
                  >
                    {user.role}
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>

        {/* Remember me checkbox */}
        <label className="flex items-center justify-center gap-2 cursor-pointer group">
          <input
            type="checkbox"
            checked={rememberMe}
            onChange={(e) => setRememberMe(e.target.checked)}
            className="w-4 h-4 rounded border-surface-4 bg-surface-1 text-sky
                       focus:ring-sky focus:ring-offset-0 cursor-pointer"
          />
          <span className="text-sm text-steel group-hover:text-lift transition-colors duration-150">
            Remember me on this computer
          </span>
        </label>
      </div>
    </div>
  );
}
