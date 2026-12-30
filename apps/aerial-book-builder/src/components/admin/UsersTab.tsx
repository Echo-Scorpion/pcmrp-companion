import { ROLE_OPTIONS } from './userRoles';
import { useState, useEffect, useCallback } from 'react';
import { Plus, Check, ShieldCheck } from 'lucide-react';
import { Loading } from '../Loading';
import { sidecarCall } from '../../hooks/useSidecar';
import { useToast } from '../../hooks/useToast';
import { ActiveUserRow, InactiveUserRow } from './UserRow';
import type { UserProfile } from '../../types';

export function UsersTab() {
  const { addToast } = useToast();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<UserProfile['role']>('engineer');
  const [addMode, setAddMode] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<UserProfile['role']>('engineer');
  const [saving, setSaving] = useState(false);

  const loadUsers = useCallback(() => {
    sidecarCall<UserProfile[]>('list_users')
      .then((result) => {
        setUsers(result);
        setLoading(false);
      })
      .catch(() => {
        addToast({ type: 'error', message: 'Failed to load users' });
        setLoading(false);
      });
  }, [addToast]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const activeAdminCount = users.filter((u) => u.is_active && u.role === 'admin').length;

  const handleAdd = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setSaving(true);
    sidecarCall<UserProfile>('add_user', { display_name: trimmed, role: newRole })
      .then((user) => {
        setUsers((prev) => [...prev, user]);
        setAddMode(false);
        setNewName('');
        setNewRole('engineer');
        addToast({ type: 'success', message: `User "${user.display_name}" created` });
      })
      .catch((err) => {
        addToast({ type: 'error', message: `Failed to add user: ${err}` });
      })
      .finally(() => setSaving(false));
  };

  const handleSaveEdit = (id: string) => {
    const trimmed = editName.trim();
    if (!trimmed) return;
    const user = users.find((u) => u.id === id);
    if (!user) return;

    // Guard: cannot demote last admin
    if (user.role === 'admin' && editRole !== 'admin' && activeAdminCount <= 1) {
      addToast({ type: 'error', message: 'Cannot demote the last admin user' });
      return;
    }

    setSaving(true);
    sidecarCall<UserProfile>('update_user', { id, display_name: trimmed, role: editRole })
      .then((updated) => {
        setUsers((prev) => prev.map((u) => (u.id === id ? updated : u)));
        setEditingId(null);
        addToast({ type: 'success', message: `User "${updated.display_name}" updated` });
      })
      .catch((err) => {
        addToast({ type: 'error', message: `Failed to update user: ${err}` });
      })
      .finally(() => setSaving(false));
  };

  const handleDeactivate = (user: UserProfile) => {
    // Guard: cannot deactivate last admin
    if (user.role === 'admin' && activeAdminCount <= 1) {
      addToast({ type: 'error', message: 'Cannot deactivate the last admin user' });
      return;
    }

    setSaving(true);
    sidecarCall<UserProfile>('deactivate_user', { id: user.id })
      .then(() => {
        setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, is_active: false } : u)));
        addToast({ type: 'info', message: `User "${user.display_name}" deactivated` });
      })
      .catch((err) => {
        addToast({ type: 'error', message: `Failed to deactivate user: ${err}` });
      })
      .finally(() => setSaving(false));
  };

  const handleReactivate = (user: UserProfile) => {
    setSaving(true);
    sidecarCall<UserProfile>('reactivate_user', { id: user.id })
      .then(() => {
        setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, is_active: true } : u)));
        addToast({ type: 'success', message: `User "${user.display_name}" reactivated` });
      })
      .catch((err) => {
        addToast({ type: 'error', message: `Failed to reactivate user: ${err}` });
      })
      .finally(() => setSaving(false));
  };

  const startEdit = (user: UserProfile) => {
    setEditingId(user.id);
    setEditName(user.display_name);
    setEditRole(user.role);
    setAddMode(false);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loading label="Loading users..." />
      </div>
    );
  }

  const activeUsers = users.filter((u) => u.is_active);
  const inactiveUsers = users.filter((u) => !u.is_active);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-lift">Users ({activeUsers.length} active)</h3>
        {!addMode && (
          <button
            onClick={() => {
              setAddMode(true);
              setEditingId(null);
            }}
            className="flex items-center gap-1 text-xs text-sky hover:text-lift
                       cursor-pointer transition-colors duration-150"
          >
            <Plus size={14} />
            Add User
          </button>
        )}
      </div>

      {/* Add user form */}
      {addMode && (
        <div className="bg-surface-3 rounded-lg p-3 space-y-3">
          <h4 className="text-xs font-medium text-steel">New User</h4>
          <input
            type="text"
            placeholder="Display name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
            className="w-full bg-surface-1 border border-surface-4 rounded px-3 py-1.5
                       text-sm text-lift placeholder:text-off
                       focus:outline-none focus:border-sky"
            ref={(el) => el?.focus()}
          />
          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as UserProfile['role'])}
            className="w-full bg-surface-1 border border-surface-4 rounded px-3 py-1.5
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
              onClick={handleAdd}
              disabled={!newName.trim() || saving}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium
                         bg-sky text-graphite rounded cursor-pointer
                         hover:bg-sky/90 transition-colors duration-150
                         disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? <Loading size="sm" /> : <Check size={12} />}
              Create
            </button>
            <button
              onClick={() => {
                setAddMode(false);
                setNewName('');
              }}
              className="px-3 py-1.5 text-xs text-steel hover:text-lift cursor-pointer
                         transition-colors duration-150"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Active users list */}
      <div className="space-y-1">
        {activeUsers.map((user) => (
          <ActiveUserRow
            key={user.id}
            user={user}
            isEditing={editingId === user.id}
            editName={editName}
            editRole={editRole}
            saving={saving}
            canDeactivate={!(user.role === 'admin' && activeAdminCount <= 1)}
            onEditNameChange={setEditName}
            onEditRoleChange={setEditRole}
            onStartEdit={() => startEdit(user)}
            onSaveEdit={() => handleSaveEdit(user.id)}
            onCancelEdit={() => setEditingId(null)}
            onDeactivate={() => handleDeactivate(user)}
          />
        ))}
      </div>

      {/* Inactive users section */}
      {inactiveUsers.length > 0 && (
        <div className="border-t border-surface-3 pt-4 mt-4">
          <h4 className="text-xs font-medium text-steel mb-2">Inactive ({inactiveUsers.length})</h4>
          <div className="space-y-1">
            {inactiveUsers.map((user) => (
              <InactiveUserRow
                key={user.id}
                user={user}
                saving={saving}
                onReactivate={() => handleReactivate(user)}
              />
            ))}
          </div>
        </div>
      )}

      {/* Admin guard notice */}
      <div className="flex items-start gap-2 text-xs text-off mt-4">
        <ShieldCheck size={14} className="mt-0.5 shrink-0" />
        <span>At least one admin user must remain active at all times.</span>
      </div>
    </div>
  );
}
