import { Pencil, Check, UserX } from 'lucide-react';
import { Loading } from '../Loading';
import type { UserProfile } from '../../types';

import { ROLE_OPTIONS, ROLE_COLORS } from './userRoles';

interface ActiveUserRowProps {
  user: UserProfile;
  isEditing: boolean;
  editName: string;
  editRole: UserProfile['role'];
  saving: boolean;
  canDeactivate: boolean;
  onEditNameChange: (value: string) => void;
  onEditRoleChange: (value: UserProfile['role']) => void;
  onStartEdit: () => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDeactivate: () => void;
}

export function ActiveUserRow({
  user,
  isEditing,
  editName,
  editRole,
  saving,
  canDeactivate,
  onEditNameChange,
  onEditRoleChange,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDeactivate,
}: ActiveUserRowProps) {
  return (
    <div
      className="bg-surface-1 rounded-lg p-3 flex items-center gap-3
                 hover:bg-surface-3/50 transition-colors duration-150"
    >
      {isEditing ? (
        /* Edit mode */
        <div className="flex-1 space-y-2">
          <input
            type="text"
            value={editName}
            onChange={(e) => onEditNameChange(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onSaveEdit()}
            className="w-full bg-surface-2 border border-surface-4 rounded px-2 py-1
                       text-sm text-lift focus:outline-none focus:border-sky"
            ref={(el) => el?.focus()}
          />
          <select
            value={editRole}
            onChange={(e) => onEditRoleChange(e.target.value as UserProfile['role'])}
            className="w-full bg-surface-2 border border-surface-4 rounded px-2 py-1
                       text-sm text-lift focus:outline-none focus:border-sky"
          >
            {ROLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <button
              onClick={onSaveEdit}
              disabled={!editName.trim() || saving}
              className="flex items-center gap-1 px-2 py-1 text-xs font-medium
                         bg-sky text-graphite rounded cursor-pointer
                         hover:bg-sky/90 transition-colors duration-150
                         disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? <Loading size="sm" /> : <Check size={12} />}
              Save
            </button>
            <button
              onClick={onCancelEdit}
              className="px-2 py-1 text-xs text-steel hover:text-lift cursor-pointer
                         transition-colors duration-150"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        /* Display mode */
        <>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-lift truncate">{user.display_name}</span>
              <span
                className={`px-2 py-0.5 text-xs font-semibold uppercase rounded ${ROLE_COLORS[user.role]}`}
              >
                {user.role}
              </span>
            </div>
            {user.last_active_at && (
              <span className="text-xs text-off">
                Last active: {new Date(user.last_active_at).toLocaleDateString()}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={onStartEdit}
              className="p-1 text-steel hover:text-lift cursor-pointer rounded
                         hover:bg-surface-3 transition-colors duration-150"
              title="Edit user"
              aria-label={`Edit ${user.display_name}`}
            >
              <Pencil size={14} />
            </button>
            <button
              onClick={onDeactivate}
              disabled={!canDeactivate}
              className="p-1 text-steel hover:text-error cursor-pointer rounded
                         hover:bg-surface-3 transition-colors duration-150
                         disabled:opacity-30 disabled:cursor-not-allowed"
              title={!canDeactivate ? 'Cannot deactivate the last admin' : 'Deactivate user'}
              aria-label={`Deactivate ${user.display_name}`}
            >
              <UserX size={14} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

interface InactiveUserRowProps {
  user: UserProfile;
  saving: boolean;
  onReactivate: () => void;
}

export function InactiveUserRow({ user, saving, onReactivate }: InactiveUserRowProps) {
  return (
    <div className="bg-surface-1/50 rounded-lg p-3 flex items-center gap-3 opacity-60">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm text-steel truncate line-through">{user.display_name}</span>
          <span
            className={`px-2 py-0.5 text-xs font-semibold uppercase rounded ${ROLE_COLORS[user.role]}`}
          >
            {user.role}
          </span>
        </div>
      </div>
      <button
        onClick={onReactivate}
        disabled={saving}
        className="px-2 py-1 text-xs text-sky hover:text-lift cursor-pointer rounded
                   hover:bg-surface-3 transition-colors duration-150
                   disabled:opacity-50 disabled:cursor-not-allowed"
        title="Reactivate user"
        aria-label={`Reactivate ${user.display_name}`}
      >
        Reactivate
      </button>
    </div>
  );
}
