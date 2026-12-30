import {
  ListTree,
  FileText,
  ScanSearch,
  GitFork,
  ChartNoAxesColumn,
  Boxes,
  GitBranch,
  History,
  ShieldCheck,
  Tags,
  Replace,
  Table2,
  ClipboardCheck,
} from 'lucide-react';

const editTasks = [
  {
    group: 'Edit',
    items: [
      ['components', 'Components', ListTree],
      ['comments', 'BOM comments', FileText],
      ['release', 'Review', ShieldCheck],
    ],
  },
  {
    group: 'Analyze',
    items: [
      ['find', 'Find in entire BOM', ScanSearch],
      ['where_used', 'Where used', GitFork],
      ['structure', 'Quantities & reports', ChartNoAxesColumn],
      ['planning', 'Material impact', Boxes],
    ],
  },
  {
    group: 'Manage revisions',
    items: [
      ['scope', 'Copy a BOM branch', GitBranch],
      ['history', 'Revision history', History],
      ['identities', 'Manage part numbers', Tags],
    ],
  },
] as const;
const bulkTasks = [
  {
    group: 'Bulk changes',
    items: [
      ['replace', 'Replace a component', Replace],
      ['import', 'Import a spreadsheet', Table2],
      ['changes', 'Review change sets', ClipboardCheck],
    ],
  },
] as const;
export type EditorTask = (typeof editTasks)[number]['items'][number][0];
export type BulkTask = (typeof bulkTasks)[number]['items'][number][0];
export type BomTask = EditorTask | BulkTask;
export function BomTasks({
  bulk,
  current,
  onSelect,
}: {
  bulk: boolean;
  current: BomTask;
  onSelect: (task: BomTask) => void;
}) {
  return (
    <nav className="bom-task-nav" aria-label={bulk ? 'Bulk change tasks' : 'BOM tasks'}>
      {(bulk ? bulkTasks : editTasks).map((group) => (
        <div key={group.group}>
          <h3>{group.group}</h3>
          {group.items.map(([key, label, Icon]) => (
            <button
              className="settings-button"
              type="button"
              key={key}
              aria-current={current === key ? 'page' : undefined}
              onClick={() => onSelect(key)}
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}
