import type { Guide } from './guide';

export const shellLessons: Guide[] = [
  {
    id: 'quick-access',
    page: 'basics',
    title: 'Find a record by number and return to your place',
    summary:
      'Use an order number from a printout or a part number from a label, even if you do not know which page to open.',
    terms:
      'quick access Ctrl K search exact match leading zeros sales order S/O PO RFQ assembly part BOM jump back',
    steps: [
      [
        'Open Quick access',
        'Select the magnifying glass in the top bar. With the side menu, press **Ctrl+K**, type the number and press Enter when there are no page matches. With top menus, **Ctrl+K** opens Quick access.',
      ],
      [
        'Type the whole number',
        'Keep any leading zeros. A page name finds a page. A full number looks for the records you can open. Use **PO 123** or **RFQ 123** to distinguish two Purchasing references.',
      ],
      [
        'Choose the right record',
        'Read the label above the description. A part, a BOM and an order may share a number. If a search could not check one area, choose **Retry** before concluding a record is missing.',
      ],
      [
        'Check the selection',
        'A sales order opens in the Book Builder picker. Verify the customer and line items before adding it. A lookup never adds units to a Book.',
      ],
      [
        'Return to the earlier task',
        'Choose **Back** to resume your previous page. Press Escape to close Quick access without opening anything.',
      ],
    ],
    outcome: 'You can inspect an exact record without creating an order or replacing a selection.',
    related: ['pin-work', 'navigation', 'find-part'],
  },
  {
    id: 'pin-work',
    page: 'basics',
    title: 'Pin a page or queue and check what needs attention',
    terms:
      'favorite favourite shortcut bookmark saved filter queue needs attention reviewer approval check delivery pending',
    summary:
      'Keep up to six shortcuts for your sign-in and open current results at the start of your shift.',
    steps: [
      [
        'Choose the task',
        'Open the page you revisit. For example, select the part types you need in Shortages, or open Receiving in Purchase orders.',
      ],
      [
        'Save the shortcut',
        'Choose **Quick access** and read the name next to **Pin**. Select it to save that page, queue or filter on this computer. Your draft, search results and quantities are never stored in the shortcut.',
      ],
      [
        'Review current work',
        'If you have review or receiving duties, **Needs attention** shows counts you can act on. Use the check time and refresh if someone may have handled a task. Select a count to open its queue.',
      ],
      [
        'Revisit the list',
        'Open the shortcut after signing in again. It uses the latest data you can see. A retired part type may return no rows. Choose **All part types** to clear the old filter.',
      ],
      [
        'Remove an old shortcut',
        'Use the pin with a line through it beside a saved shortcut. Removing a shortcut leaves all work in place.',
      ],
    ],
    outcome: 'You can start from a recurring task without saving a stale list of records.',
    related: ['quick-access'],
  },
  {
    id: 'rollout-systems',
    page: 'settings',
    title: 'Try a new system with selected employees',
    terms:
      'pilot permission enable disable rollout opt in admin systems supervisors My Work digital work order printed',
    summary:
      'Give a small team access first. Existing employees can keep using the printed workflow.',
    steps: [
      [
        'Choose a system',
        'A company administrator opens **Settings** and chooses **Systems**. Each system has its own audience. My Work and Pick Lists can be tried independently.',
      ],
      [
        'Choose an audience',
        'Select **Selected employees** for a pilot. Choose participants and supervisors. Administrators can supervise enabled systems even when their name is absent. For Agent connections, every user including an administrator must be listed. Having access to a system alone does not grant Purchasing or Engineering authority.',
      ],
      [
        'Check before saving',
        'Review the list and choose **Save access**. If another administrator saved a change, use **Reload** and review the new list before trying again.',
      ],
      [
        'Check the employee menu',
        'The page appears after the next access check. An employee can keep using printed Work Orders. If a page is missing, check their sign-in and any separate duties for that task.',
      ],
      [
        'End a pilot',
        'Choose **Off** and save when the team is ready to stop. Leave active work in a saved state first. Earlier records are retained.',
      ],
    ],
    warning:
      'Agent connections always require a named employee, including administrators. Choose only people who need the company-approved tool.',
    outcome:
      'Named employees can try the system while the rest of the team keeps the existing workflow. Administrators can supervise enabled systems.',
    related: ['permissions', 'navigation'],
  },
  {
    id: 'excel-preview',
    page: 'inventory',
    title: 'Check your filtered Excel workbook before saving',
    terms:
      'Excel export preview sum total subtotal units filtered spreadsheet xlsx shortage quantity negative',
    summary: 'Review all rows that will be saved, including rows outside the visible grid.',
    steps: [
      [
        'Narrow the rows',
        'Use the page filters to choose the records for the workbook. Check the part number or part types you selected.',
      ],
      [
        'Use Preview next to Export Excel',
        'Check **Start with** and the row count. Open **Choose columns** to check fields and set their positions. In the BOM Editor, select **Through level** to set the last level. Use **Pick rows** for individual lines. Your changes affect this workbook only.',
      ],
      [
        'Read totals with their units',
        'Negative balances reduce the total for their unit. Compare eaches to eaches and packs to packs. If a total is missing, inspect the individual rows before using any quantity.',
      ],
      [
        'Save or adjust',
        'Choose **Save workbook** to save what you reviewed. **Cancel** returns to the page without saving. If your data changed, check a fresh preview.',
      ],
    ],
    outcome: 'The saved workbook matches the selection you reviewed.',
    related: ['export-excel', 'find-part'],
  },
];
export const shellCaptions = {
  'quick-access': [
    'Open Quick access from the top bar.',
    'Type the exact order number from the printout.',
    'Read the record kind before opening a match.',
    'Check the order in Book Builder. It has not been added to the Book.',
    'Choose Back to return to Inventory.',
  ],
  'pin-work': [
    'Choose Quick access from the page you want to keep.',
    'Pin Inventory for this sign-in on this computer.',
    'Use the time beside Needs attention to see when the queues were checked.',
    'A shortcut opens the latest data you can see.',
    'Remove a shortcut here without changing any records.',
  ],
  'rollout-systems': [
    'Open Settings as a company administrator.',
    'Choose Systems to see who can use each page.',
    'Pick a system and check its current audience.',
    'Start with Selected employees.',
    'Choose employees and supervisors. Administrators can supervise an enabled system. Agent connections always require a named user.',
    'Review your choices and save access.',
    'The system now shows its saved audience. Printed Work Orders remain available.',
  ],
  'excel-preview': [
    'Filter to the parts you want to export.',
    'Preview the filtered workbook.',
    'Check the row count before saving.',
    'Cancel to adjust the selection without saving.',
  ],
} as const;
