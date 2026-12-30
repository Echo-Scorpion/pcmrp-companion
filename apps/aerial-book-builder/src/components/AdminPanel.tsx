import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { PartTypesTab } from './admin/PartTypesTab';
import { PrintingTab } from './admin/PrintingTab';
import { SettingsTab } from './admin/SettingsTab';
import { UsersTab } from './admin/UsersTab';

export type AdminTab = 'part-types' | 'printing' | 'settings' | 'users';

interface AdminPanelProps {
  open: boolean;
  onClose: () => void;
  initialTab?: AdminTab;
}

export function AdminPanel(props: AdminPanelProps) {
  return props.open ? <OpenAdminPanel key={props.initialTab ?? 'part-types'} {...props} /> : null;
}

function OpenAdminPanel({ open: isOpen, onClose, initialTab = 'part-types' }: AdminPanelProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const tabs: { id: AdminTab; label: string }[] = [
    { id: 'part-types', label: 'Part Types' },
    { id: 'printing', label: 'Printing' },
    { id: 'settings', label: 'Settings' },
    { id: 'users', label: 'Users' },
  ];

  return (
    <>
      {/* Overlay */}
      <div
        className="fixed inset-0 bg-black/50 z-40"
        role="button"
        tabIndex={0}
        aria-label="Close admin panel"
        onClick={onClose}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onClose();
          }
        }}
      />

      {/* Panel */}
      <div
        className="fixed top-0 right-0 h-full w-[480px] bg-surface-2 z-50
                   flex flex-col animate-slide-in-right shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-surface-3">
          <h2 className="text-lg font-semibold text-lift">Admin</h2>
          <button
            onClick={onClose}
            className="p-1 text-steel hover:text-lift cursor-pointer rounded
                       hover:bg-surface-3 transition-colors duration-150"
            aria-label="Close admin panel"
          >
            <X size={20} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-surface-3">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 px-3 py-2.5 text-sm cursor-pointer transition-colors
                         duration-150
                         ${
                           activeTab === tab.id
                             ? 'text-lift font-medium border-b-2 border-sky'
                             : 'text-steel hover:text-lift'
                         }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto p-4">
          {activeTab === 'part-types' && <PartTypesTab />}
          {activeTab === 'printing' && <PrintingTab />}
          {activeTab === 'settings' && <SettingsTab />}
          {activeTab === 'users' && <UsersTab />}
        </div>
      </div>
    </>
  );
}
