import type { Chapter } from './handbook';

export const everyday: Chapter[] = [
  {
    goal: 'start',
    lesson: 'welcome',
    title: 'Find your first part and get back to your work',
    summary:
      'Start with a number on a drawing. Check the part in Inventory and find the assembly that uses it.',
    example:
      'A coworker asks which assembly uses the boom bracket FAB-001. These are sample numbers. Use a part you know for your own lookup.',
    words: ['Part number', 'Assembly', 'Capture'],
    terms: 'first day where do I start new here first shift beginner getting started',
    steps: [
      [
        'Check where you are',
        'Look at the company and sign-in. If you see **UTEM-Practice**, you are in the practice window. Check **Connected** and the latest source check. Leave shared records alone while you learn.',
      ],
      [
        'Find the bracket',
        'Choose **Inventory**. Type **FAB-001** in **Search inventory**. If you only know the name, type **bracket**. Match the number and description before you choose it.',
      ],
      [
        'Read the part',
        'In **Part details**, check the stock unit. EA means each. Open **Where this part is used**. In this example you see **ASSEMBLY-1**. This is the larger item that needs the bracket.',
      ],
      [
        'Return to the list',
        'If you opened a different page, choose **Back**. Close **Part details** to see your search again. Press **F1** anywhere for this handbook. **Esc** closes Help and returns to your work.',
      ],
    ],
    outcome:
      'You can tell your coworker the exact bracket number and the assembly that uses it. The lookup leaves stock alone.',
    fix: [
      'The list is empty',
      'Choose **Clear all**, then search for just **bracket**. Check the connection and source date before deciding that a part is missing.',
    ],
    see: ['find-part', 'stock-detail', 'navigation', 'learn-help'],
  },
  {
    goal: 'start',
    lesson: 'learn-help',
    title: 'Find an answer without losing your place',
    summary: 'Open a lesson over your work, find one step and return to the same field.',
    example:
      'You have typed part of a description. You want only parts with both words. Leave Advanced search open while you look up the next step.',
    words: ['Part number', 'BOM', 'Permission'],
    terms:
      'learn help F1 chapter courses full tutorial video resume completion progress training search glossary keyboard',
    steps: [
      [
        'Keep your work open',
        'Press **F1**. Choose **Handbook** and enter “narrow a long list”. Press **Enter** to open the first match. Help leaves the form underneath.',
      ],
      [
        'Read just the step you need',
        'Open **Jump to a written step** and choose **Require both words**. Look for the & sign between the two search words. **Words in this example** explains the terms. To look up another word like BOM, choose **Back to guides → Glossary** and replace the search.',
      ],
      [
        'Choose a film if that helps',
        'Use **Videos** for a demonstration. If **Courses** appears, clear the search and choose a whole job. Pause the film. Pick a chapter by name or expand **Jump to a step** and choose a caption. **Read video steps** works even if a film fails.',
      ],
      [
        'Return when ready',
        'Choose **Return to task** or press **Esc**. Check the words you typed earlier. Add the & sign and the second word yourself. Only **Show matching parts** runs the new search.',
      ],
      [
        'Find your place later',
        'Open **F1 → Home** to return to the last unfinished lesson. **Resume at** starts a course at your saved step. Choose **Mark complete** to keep the lesson in **Completed**. Course exercises let you check your own answer. A supervisor records job qualifications separately.',
      ],
    ],
    outcome:
      'Your first entry is still there when Help closes. You can finish the search and open the same lesson later.',
    fix: [
      'You cannot find a lesson you finished',
      'Clear the search and choose **All pages**. Look in **Completed** and **Review updates**. Use the same sign-in, computer and workspace. If storage is unavailable, marks last only until you close Help.',
    ],
    see: ['find-part', 'quick-access', 'navigation', 'connection'],
  },
  {
    goal: 'start',
    lesson: 'quick-access',
    title: 'Jump to a page or an exact record',
    summary: 'Use the keyboard with the side menu or top menus. Keep a useful page one click away.',
    example:
      'You have order 000071 on paper. You need the order itself and want to get back to your part search afterwards.',
    words: ['PO', 'Queue'],
    terms: 'keyboard shortcut ctrl k find page number leading zeros pin favorites bookmarks',
    steps: [
      [
        'Choose the right search',
        'Press **Ctrl+K**. In the side menu, type a page name in **Find a page**. With top menus, **Quick access** opens. The magnifying glass in the top bar opens Quick access in either layout.',
      ],
      [
        'Keep all the digits',
        'In **Quick access**, enter **PO 000071** if you can view purchase orders. Leave the zeros in place. Check the result type, number and description. Choose the matching order.',
      ],
      [
        'Save a shortcut',
        'For work you repeat, open **Quick access** on the page or queue you want. Use the pin control. You can keep up to six. A pin returns to a fresh view, so check the current rows each time.',
      ],
      [
        'Find your way back',
        'Close Quick access with **Esc**. Use **Back** after a page change. To look up instructions instead, press **F1** and type a task such as “find a part”.',
      ],
    ],
    outcome:
      'You can open the right result and return to your earlier page without retyping the search.',
    fix: [
      'A number matches two kinds of record',
      'Include the type. **RFQ 000071** asks for a quote request. **PO 000071** asks for an order. If a source could not be checked, use **Retry** before assuming the record is missing.',
    ],
    see: ['pin-work', 'navigation', 'connection'],
  },
  {
    goal: 'start',
    lesson: 'connection',
    title: 'Check old data or a missing reply',
    summary:
      'Find out whether your screen is current. Check an interrupted action before trying again.',
    example:
      'The catalog says 9 a.m. The last successful source check was 9:30. A save just lost its reply.',
    words: ['Capture', 'Pending', 'Revision'],
    terms:
      'offline unavailable never heard back stuck hung disconnected crash failed refresh duplicate retry',
    steps: [
      [
        'Read the connection message',
        '**Connected** means the service can answer. A saved offline result is the last data this device received. Note the time and any message on the screen.',
      ],
      [
        'Compare both times',
        'Read the catalog capture time and the latest successful source check. **PCMRP checked, data unchanged** at 9:30 can explain why the capture still says 9. A failed check leaves the latest data uncertain.',
      ],
      [
        'Look for the first attempt',
        'Keep the original reference. When connected, use **Review my work → Pending work** where available. Open the original request or order and check its status and history. A lost reply can follow a successful save.',
      ],
      [
        'Choose one next action',
        'If the result is confirmed, use it. If the screen offers a check for that same request, use that check. If the result stays uncertain, give the reference, time and exact message to the person who can verify it.',
      ],
    ],
    outcome:
      'You have a confirmed result or one unresolved reference to follow up. You have avoided a second submission.',
    fix: [
      'Refresh did not confirm the save',
      '**Refresh** asks for the current view. Reopen the original action and check its result separately. For **Access unavailable**, ask an administrator to check your sign-in.',
    ],
    see: ['recovery-task-handoff', 'recovery-task-receipt', 'updates'],
  },
  {
    goal: 'stock',
    lesson: 'find-part',
    title: 'Narrow a long list to the right part',
    summary: 'Find a part from two pieces of its description and keep the search for tomorrow.',
    example:
      'The print says “boom bracket”. Many parts contain “bracket”. You need the one with both words.',
    words: ['Part number', 'Stock unit', 'Assembly'],
    terms: 'words description filters star wildcard advanced search search again save my filters',
    steps: [
      [
        'Start with one word',
        'Open **Inventory** and type **bracket** in **Search inventory**. Read a few descriptions. Look for a second word that sets your part apart.',
      ],
      [
        'Require both words',
        'Choose **Advanced search**. In **Part number or description**, enter *boom* & *bracket*. Each star allows extra letters. The & sign requires both words.',
      ],
      [
        'Keep the filters',
        'In the same window, expand **My saved searches**. Enter “Boom brackets” in **Search name**. Choose **Save search**. This keeps your filters and sort order on this computer.',
      ],
      [
        'Confirm the row',
        'Choose **Show matching parts**. Open **FAB-001**. Check the description and unit. Choose **Where this part is used**. In this example **ASSEMBLY-1** needs the bracket.',
      ],
      [
        'Run the search another day',
        'Open **Advanced search → My saved searches**. Choose “Boom brackets” under **Saved search**. Choose **Run search** for current matches or **Load filters** to change the words first.',
      ],
    ],
    outcome:
      'The result contains both words. The saved search keeps the filters and can find new matching parts later.',
    fix: [
      'A known part is missing',
      'Remove a type or stock filter first. Choose **Clear all** and try the exact part number to check whether a filter ruled it out.',
    ],
    see: ['inventory-task-search-impact', 'stock-detail', 'excel-preview'],
  },
  {
    goal: 'stock',
    lesson: 'inventory-task-stock-recount',
    title: 'Explain a stock balance and ask for a recount',
    summary:
      'Separate what is on the shelf from what can cover a build. Record a difference without changing stock.',
    example:
      'Eight seals are on hand. Three are restricted. A job needs seven on October 20. Two more should arrive on October 22.',
    words: ['On hand', 'Planning eligible', 'Need-by date', 'To Make'],
    terms: 'on shelf count wrong shortage available quantity variance restricted',
    steps: [
      [
        'Check the areas',
        'In **Inventory**, choose the seal. Open **Stock and demand timeline**. Read the capture time and stock unit. Eight total minus three restricted leaves **five** that can cover this job.',
      ],
      [
        'Read the dates',
        'The two incoming seals cover the remaining quantity. **To Make** can be zero. The job still needs two seals two days before delivery. Tell the planner which date is at risk.',
      ],
      [
        'Ask for a count',
        'If Stores looks short, open **Review a balance or request a recount**. Check for an open case first. Choose **Stores**, **Unexpected balance**, then **Request recount** if a new count is needed.',
      ],
      [
        'Record what you saw',
        'On the case, choose **Compare current capture**. Count in the same unit. If the shelf holds four, enter **4** in **Observed stock units**. Choose **Record count only**.',
      ],
    ],
    outcome:
      'The case shows four counted against five expected, a difference of −1. The captured balance stays five until an authorized correction.',
    fix: [
      'The balance changed during the count',
      'Compare the current capture again. Check for a recent move and recount the same area. Keep one case for that difference.',
    ],
    see: ['stock-detail', 'inventory-task-lot-jobs', 'delivery-risk'],
  },
  {
    goal: 'stock',
    lesson: 'excel-preview',
    title: 'Save a workbook with totals you can explain',
    summary: 'Check which rows will go into Excel and compare quantities in the same unit.',
    example:
      'You need a parts list with 12 bolts, a balance of −2 bolts and 6 feet of hose. Adding all three rows would hide the difference between pieces and feet.',
    words: ['Stock unit', 'On hand', 'BOM'],
    terms: 'spreadsheet excel xlsx export rows columns worksheet filter file download',
    steps: [
      [
        'Choose the rows',
        'In **Inventory**, narrow the result with the part or type filters. Check the first and last matching part numbers. Scrolling alone does not choose rows.',
      ],
      [
        'Inspect the preview',
        'Use **Preview** next to **Export Excel**. Check the sheet name, row count and columns. Here you want three parts. Use **Pick rows** if you need only some of them.',
      ],
      [
        'Compare like units',
        'Read each unit total separately. Twelve plus negative two leaves **10 EA**. The hose stays **6 FT**. If a unit is missing, check that row before using the total.',
      ],
      [
        'Save the reviewed copy',
        'Choose **Save workbook**. Pick a folder and name. Open the saved file and compare the headings, row count, units and totals with the preview.',
      ],
    ],
    outcome:
      'The workbook has three rows and shows the signed quantities. You can explain why pieces and feet have separate totals.',
    fix: [
      'The preview includes extra parts',
      'Choose **Cancel**. Check the filters and selection, then preview again. Use a fresh preview if the source changed.',
    ],
    see: ['export-excel', 'find-part', 'stock-detail'],
  },
  {
    goal: 'setup',
    lesson: 'settings-task-workstation',
    title: 'Set up a shared desk and hand it over',
    summary: 'Choose the menu and printer, then check drafts before switching employees.',
    example:
      'You want the top menus and a stapled Book at this desk. Another employee uses the computer next.',
    words: ['Queue', 'Pending', 'Verified original'],
    terms: 'switch sign in password change computer preferences paper printer top menus sign out',
    steps: [
      [
        'Check the employee',
        'In the shared window, open **My account**. Confirm the employee and role before making changes. Use your own sign-in.',
      ],
      [
        'Choose the layout',
        'Open **Settings → Navigation**. Select **Use Top Menus** for this computer. To use that layout on desks without a local choice, choose **Save as my default** and check **On other computers**.',
      ],
      [
        'Check the Book printer',
        'In **Printing**, look under **Books**. Select the printer, paper, copies and finishing. Choose **Save print preferences** and check the confirmation. Other document types have separate settings.',
      ],
      [
        'Check before leaving',
        'In **My account**, use **Return** beside any tracked draft. Check each item awaiting confirmation. Check other windows too. For an employee account, sign out and wait for **Sign in to Companion**.',
      ],
    ],
    outcome:
      'The Book printer belongs to this desk. Your menu choice follows the settings you chose. No test page was sent.',
    fix: [
      'Stapling disappeared',
      'Choose **Refresh printers**. Check the queue and supported options. Select a printer that can staple or choose **No staple** if loose sheets are acceptable.',
    ],
    see: ['password', 'printer', 'navigation', 'updates'],
  },
  {
    goal: 'setup',
    lesson: 'permissions',
    title: 'Give a teammate the right access',
    summary:
      'Check the employee, the task and the exact rights needed. Use a small pilot before widening access.',
    example:
      'A receiver needs to inspect deliveries. They have no reason to approve an order. An authorized administrator reviews the change.',
    words: ['Permission', 'Pilot', 'PO'],
    terms:
      'role setup employee sign in missing page rights users grant supervisor administrator enable systems',
    steps: [
      [
        'Find the employee',
        'Open **Settings → Users** with user management access. Verify the account and role. If this is a new employee, follow the setup guide before sharing any sign-in instructions.',
      ],
      [
        'Choose only the duties needed',
        'For the receiver, check **View supplier prices, quotes and purchase orders** and **Receive and inspect purchase orders**. Leave order approval off. Check the effective access and anything the employee would lose before saving.',
      ],
      [
        'Check optional pages separately',
        'An administrator can use **Settings → Systems** and **Selected employees** for a pilot. Select the system, members and supervisors. Review the list before **Save access**. Some connections require a named employee even for administrators.',
      ],
      [
        'Verify the result',
        'Ask the employee to check their own access after the change. They should see the receiving task. Check the approval permission separately. Opening a tutorial has no effect on the employee’s duties.',
      ],
    ],
    outcome:
      'The receiver can follow the receiving workflow without gaining order approval from this change.',
    fix: [
      'The page appears but an action is missing',
      'Review the employee’s role, the system assignment and the separate action permission. If the window reports an access change, reopen it under the correct sign-in.',
    ],
    see: ['invite', 'purchase-permissions', 'settings-task-access', 'rollout-systems'],
  },
];
