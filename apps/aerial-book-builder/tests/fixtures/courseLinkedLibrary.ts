import type { ServiceContext } from '../../src/service/generated/types.gen';
import type { LibraryItem, LibraryPreview } from '../../src/service/linkedLibrary';

export type PracticeRequest = {
  expected_context: ServiceContext;
  command: { action: string; id?: string; folders?: string[]; item?: LibraryItem };
};

const linked = {
  id: 'be65c540-b831-4749-af44-bd7cd827b35c',
  name: 'Assembly handovers',
  parent: 'Practice company',
};
const workbook = 'WO-15 kit list.xlsx';
const briefing = 'WO-15 shift brief.pptx';

function entry(name: string, options: Partial<LibraryItem> = {}): LibraryItem {
  return {
    name,
    folder: false,
    bytes: 4096,
    modified: Date.parse('2026-12-21T14:00:00Z'),
    onlineOnly: false,
    version: 'original',
    ...options,
  };
}

function workbookPreview(moved: boolean): LibraryPreview {
  return {
    kind: 'office',
    truncated: false,
    sections: [
      {
        title: 'Jobs',
        rows: [
          ['Job', 'Part', 'Serial', 'Tote'],
          ['WO-15', 'FAB-001', '23', '0042'],
          ['WO-51', 'FAB-101', '25', '0043'],
        ],
      },
      {
        title: 'Tote locations',
        rows: [
          ['Tote', 'Pieces', 'Rack', 'Handover'],
          ['0042', '12', moved ? 'W4' : 'E2', '14:30'],
          ['0043', '18', 'W2', '15:30'],
        ],
      },
    ],
  };
}

// All state, including the simulated OneDrive interruption, lives in this
// scenario. No filesystem handle, desktop app or external service is used.
export function handoverPractice() {
  const actions: string[] = [];
  let attached = false;
  let online = false;
  let moved = false;
  let account: ServiceContext | undefined;

  function files(folders?: string[]) {
    if (!folders?.length)
      return [
        entry('Day shift', { folder: true, bytes: 0 }),
        entry('Second shift', { folder: true, bytes: 0 }),
        entry('Read me.txt', { bytes: 103 }),
      ];
    if (folders.length !== 1 || folders[0] !== 'Second shift') throw new Error('library-denied');
    return [
      entry('Previous week', { folder: true, bytes: 0 }),
      entry(
        workbook,
        moved
          ? { version: 'moved', modified: Date.parse('2026-12-21T20:05:00Z'), bytes: 26624 }
          : { bytes: 24576 },
      ),
      entry('WO-51 kit list.xlsx', { bytes: 20480 }),
      entry('WO-15 counts.xlsm', { bytes: 360448 }),
      entry('WO-15 pick log.csv', { bytes: 1024 }),
      entry(briefing, {
        bytes: 786432,
        onlineOnly: true,
        modified: Date.parse('2026-12-21T20:00:00Z'),
      }),
    ];
  }

  function preview(item: LibraryItem): LibraryPreview {
    if (item.name === workbook) return workbookPreview(moved);
    if (item.name === 'Read me.txt')
      return {
        kind: 'text',
        text: 'For the 14:30 handover, use Second shift. Check the kit list and the shift brief.',
        truncated: false,
      };
    if (item.name === briefing) {
      if (!online) throw new Error('library-unavailable');
      return {
        kind: 'office',
        truncated: false,
        sections: [
          {
            title: 'Slide 1',
            rows: [
              ['Second shift handover'],
              ['WO-15 • FAB-001 • Serial 23'],
              ['Next handover at 14:30'],
            ],
          },
          {
            title: 'Slide 2',
            rows: [
              ['Rack E2 is reserved for incoming parts.'],
              ['Tote 0042 has moved.'],
              ['Check the updated kit list before collecting it.'],
            ],
          },
        ],
      };
    }
    throw new Error('library-format');
  }

  function run({ expected_context: context, command }: PracticeRequest) {
    const { action, id, folders, item } = command;
    actions.push(action);
    if (!context?.actor_sid || !context.instance_id) throw new Error('library-denied');
    account ??= { ...context };
    if (account.actor_sid !== context.actor_sid || account.instance_id !== context.instance_id)
      throw new Error('library-denied');
    if (action === 'list') return { links: attached ? [{ ...linked }] : [], practice: true };
    if (action === 'link') {
      attached = true;
      return { linked: { ...linked } };
    }
    if (!attached || id !== linked.id) throw new Error('library-denied');
    if (action === 'unlink') {
      attached = false;
      return { removed: true };
    }
    if (action === 'browse') return { items: files(folders), limited: false, skipped: 0 };
    if (action === 'preview' && item) {
      const current = files(folders).find((file) => file.name === item.name && !file.folder);
      if (!current) throw new Error('library-denied');
      if (
        current.version !== item.version ||
        current.modified !== item.modified ||
        current.bytes !== item.bytes
      )
        throw new Error('library-changed');
      return preview(current);
    }
    // An accidental Open original cannot fall through to a real desktop call.
    throw new Error('library-denied');
  }
  return {
    run,
    actions,
    reconnect: () => {
      online = true;
    },
    moveTote: () => {
      moved = true;
    },
  };
}
