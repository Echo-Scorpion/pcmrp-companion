import {
  type LucideIcon,
  BriefcaseBusiness,
  Columns3,
  BookOpenCheck,
  GraduationCap,
  CalendarRange,
  Timer,
  LibraryBig,
  ClipboardPenLine,
  Plug,
  Handshake,
  PackageSearch,
  ListChecks,
  Boxes,
  BookOpen,
  ChartNoAxesColumn,
  ClipboardCheck,
  Replace,
  ClipboardList,
  DraftingCompass,
  Factory,
  Files,
  FolderLock,
  Package,
  Network,
  FileText,
  ShoppingCart,
  ReceiptText,
} from 'lucide-react';
import type { UiKey } from './interfaceLanguage';
import type { PageGroup } from './WorkspaceSidebar';
import { systemCatalog, type SystemId } from './companySystems';
import { topMenuLabels, workflowLabels, type Workflow } from './workspacePages';

type DepartmentName = (typeof systemCatalog)[SystemId][1];
export type Department = {
  label: DepartmentName;
  icon: LucideIcon;
  pages: { id: Workflow; label: UiKey; icon: LucideIcon }[];
};

const optionalIcons: Record<SystemId, LucideIcon> = {
  dispatch: BriefcaseBusiness,
  picking: ListChecks,
  kanban: Columns3,
  procedures: BookOpenCheck,
  skills: GraduationCap,
  planning: CalendarRange,
  sales: ReceiptText,
  'lead-times': Timer,
  documents: LibraryBig,
  forms: ClipboardPenLine,
  'agent-api': Plug,
};

const baseDepartments: Department[] = [
  {
    label: 'Production',
    icon: Factory,
    pages: [
      { id: 'books', label: workflowLabels.books, icon: BookOpen },
      { id: 'reports', label: workflowLabels.reports, icon: ChartNoAxesColumn },
      { id: 'work-orders', label: workflowLabels['work-orders'], icon: ClipboardList },
      { id: 'shortages', label: workflowLabels.shortages, icon: PackageSearch },
    ],
  },
  {
    label: 'Purchasing',
    icon: ShoppingCart,
    pages: [
      { id: 'mrp', label: topMenuLabels.mrp, icon: ListChecks },
      { id: 'quotes', label: topMenuLabels.quotes, icon: FileText },
      { id: 'purchase-orders', label: workflowLabels['purchase-orders'], icon: ReceiptText },
    ],
  },
  {
    label: 'Engineering',
    icon: DraftingCompass,
    pages: [
      { id: 'drawings', label: workflowLabels.drawings, icon: Files },
      { id: 'parts', label: workflowLabels.parts, icon: Boxes },
      { id: 'bom-editor', label: workflowLabels['bom-editor'], icon: Network },
      { id: 'ecns', label: workflowLabels.ecns, icon: ClipboardCheck },
      { id: 'vault', label: workflowLabels.vault, icon: FolderLock },
    ],
  },
  { label: 'Sales', icon: Handshake, pages: [] },
  { label: 'Connections', icon: Plug, pages: [] },
];

// Build both layouts from the same employee-specific list. A disabled system has no focusable entry.
export function visibleDepartments(enabled: readonly SystemId[]): Department[] {
  return baseDepartments
    .map((group) => ({
      ...group,
      pages: [
        ...group.pages,
        ...enabled
          .filter((id) => systemCatalog[id][1] === group.label)
          .map((id) => ({ id, label: workflowLabels[id], icon: optionalIcons[id] })),
      ],
    }))
    .filter((group) => group.pages.length > 0);
}

export const bomMenu = [
  ['bom-editor', Network],
  ['bom-bulk', Replace],
] as const;

// Dock the list in the parent if a separate flyout would be clipped.
// Measure the full rectangles so fractional pixels at display zoom still count.
export function flyoutSide(
  viewport: Pick<DOMRect, 'width' | 'height'>,
  anchor: Pick<DOMRect, 'left' | 'right' | 'top'>,
  flyout: Pick<DOMRect, 'width' | 'height'>,
  rtl: boolean,
  scrolling: boolean,
) {
  if (viewport.width <= 520 || scrolling || anchor.top + flyout.height > viewport.height - 8)
    return 'inline';
  const fitsLeft = anchor.left >= flyout.width;
  const fitsRight = viewport.width - anchor.right >= flyout.width;
  if (fitsLeft && (rtl || !fitsRight)) return 'left';
  return fitsRight ? 'right' : 'inline';
}

export const sidebarFor = (departments: Department[]): PageGroup[] => [
  { label: 'Workspace', pages: [{ id: 'inventory', icon: Package }] },
  ...departments.map(
    ({ label, pages }): PageGroup => ({
      label,
      pages: pages.flatMap<PageGroup['pages'][number]>((page) =>
        page.id === 'bom-editor' ? bomMenu.map(([id, icon]) => ({ id, icon })) : [page],
      ),
    }),
  ),
];
