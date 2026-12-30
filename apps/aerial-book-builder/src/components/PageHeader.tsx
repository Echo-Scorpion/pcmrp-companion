import type { ReactNode } from 'react';
import { PageHelp } from '../service/guides/PageHelp';

interface PageHeaderProps {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
}

/**
 * Shared page header: icon, title, optional subtitle/badge, and action buttons slot.
 * All pages should use this for consistent styling.
 */
export function PageHeader({ icon: Icon, title, subtitle, badge, actions }: PageHeaderProps) {
  return (
    <div className="page-header flex flex-wrap items-center justify-between gap-3 shrink-0 px-6 py-3 border-b border-surface-3">
      <div className="flex items-center gap-3 min-w-0">
        <Icon size={20} className="text-steel shrink-0" />
        <h1 className="text-lg font-heading font-semibold text-lift truncate">{title}</h1>
        <PageHelp title={title} />
        {subtitle && <span className="text-xs text-steel shrink-0">{subtitle}</span>}
        {badge}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
