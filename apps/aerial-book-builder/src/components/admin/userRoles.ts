import type { UserProfile } from '../../types';

export const ROLE_OPTIONS: { value: UserProfile['role']; label: string }[] = [
  { value: 'admin', label: 'Admin' },
  { value: 'scheduler', label: 'Scheduler' },
  { value: 'buyer', label: 'Buyer' },
  { value: 'engineer', label: 'Engineer' },
];

export const ROLE_COLORS: Record<UserProfile['role'], string> = {
  admin: 'bg-error/20 text-error',
  scheduler: 'bg-warning/20 text-warning',
  buyer: 'bg-sky/20 text-sky',
  engineer: 'bg-success/20 text-success',
};
