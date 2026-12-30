import type { Chapter } from './handbook';

export const production: Chapter[] = [
  {
    goal: 'sell',
    lesson: 'new-sales',
    title: 'Take a customer order from request to plan',
    summary:
      'Keep the date the customer wants, the date you promise and the date the shop needs the parts separate.',
    example:
      'A customer asks for six FAB-001 brackets at $12.50 each before discounts and tax. They want them January 12. You agreed on January 14. The shop needs the parts January 8.',
    words: ['Sales order', 'Customer PO', 'Need-by date', 'Draft'],
    terms: 'enter sales order SO customer commitment requested promised required',
    steps: [
      [
        'Start the draft',
        'Open **Sales → Sales Orders → New draft**. Check the order date. Enter the account, customer and their **Customer PO**. Compare **Bill to** and **Ship to** with the request. Check terms and currency.',
      ],
      [
        'Enter one line',
        'On **Line 1**, use **Find** to choose FAB-001. Confirm EA, then enter **6** and **12.50** in USD. Verify the discount and tax before entering either. Six times $12.50 gives $75 before those adjustments.',
      ],
      [
        'Set each date',
        'Enter January 12 for **Requested**, January 14 for **Promised** and January 8 for **Required**. Use the agreed year. Check these dates for each line.',
      ],
      [
        'Save and check',
        'Choose **Review draft**, check the line and estimate, then **Save draft**. Keep the CS number. A draft shows zero going to planning.',
      ],
      [
        'Check the commitment',
        'A Sales supervisor can choose **Confirm order**, give a reason and confirm. Reopen the same CS number. Check **Open** and **6 to planning**.',
      ],
    ],
    outcome:
      'The open order contributes six brackets to Companion planning. Confirmation leaves invoicing and stock movements separate.',
    fix: [
      'A copied order shows the old reference',
      'Stop before confirmation. Check the new customer PO, addresses, prices and dates. Look for the existing order before entering the same demand again.',
    ],
    see: ['use-sales', 'hold-sales', 'blanket-sales'],
  },
  {
    goal: 'sell',
    lesson: 'blanket-sales',
    title: 'Schedule part of a blanket order',
    summary: 'Plan just the quantities the customer has asked you to deliver on specific dates.',
    example:
      'The customer can call for 50 plates. They have scheduled 10 and now want another 15. A separate line covers four brackets.',
    words: ['Blanket', 'Release', 'Sales order'],
    steps: [
      [
        'Find the plate line',
        'In **Sales Orders → Companion orders**, open the CS number. Verify the customer and find the line for the 50 plates. Check the existing 10-piece release.',
      ],
      [
        'Add the second date',
        'A Sales supervisor chooses **Amend order**. On the plate line under **Blanket releases**, choose **Add release**. Enter **15** and the requested, promised and required dates for this portion.',
      ],
      [
        'Check the balance',
        'Ten plus fifteen makes **25** scheduled. Fifty minus twenty-five leaves **25** unreleased. Check the four regular brackets on their own line.',
      ],
      [
        'Verify the amendment',
        'Choose **Review amendment**, record the customer’s reason and choose **Apply amendment**. Check the delivery schedule on the same order.',
      ],
    ],
    outcome:
      'The blanket contributes 25 plates to planning. The other 25 stay available for later releases. The four brackets retain their own date.',
    fix: [
      'The planned quantity looks doubled',
      'Check for a regular line entered as well as the blanket. Count each release once. The 50 is the allowance. Never add it to the 25 already scheduled.',
    ],
    see: ['new-sales', 'hold-sales'],
  },
  {
    goal: 'plan',
    lesson: 'production-report',
    title: 'Find how many assemblies can start today',
    summary: 'Trace an assembly across two orders and make a report for just the rows you need.',
    example:
      'SO1 needs four assemblies and SO2 needs two. Each uses two clips. Eight clips are available to those orders.',
    words: ['Production Orders Report', 'Allocation', 'To Make', 'Need-by date'],
    terms: 'material limit how many can start orders required planned production report',
    steps: [
      [
        'Select both orders',
        'In **Production → Production Reports**, choose **New Report** if needed. Select **Sales Orders**, enter **SO1, SO2** and check the planning date. Leave **Unit types** empty for all units.',
      ],
      [
        'Explain the six',
        'Use **Search rows** to find the assembly. Choose **View components → Order breakdown**. Compare **Required** and **To make**. The total of six already includes the four plus the two.',
      ],
      [
        'Find the limit',
        'Read **Material limit → Limits starts**. Six assemblies need twelve clips. Eight divided by two allows **four** whole starts, assuming the other components are ready. Check the expected date for the last four clips under **Incoming supply**.',
      ],
      [
        'Choose the report rows',
        'Check **Filtered totals** and the row count. Clear the search first if the report should include other assemblies. Every matching row across pages goes into the report.',
      ],
      [
        'Review the PDF',
        'Choose **Generate PDF**. Review any warnings before **Generate original PDF**. Use **View PDF** to verify the rows, then **Save PDF** if you need a copy.',
      ],
    ],
    outcome:
      'You can explain six required, four supported by the clips and two still waiting. This material check reserves no parts or labor.',
    fix: [
      'The report shows just one part',
      'Check **Search rows**, the type filter and **Needs manufacturing only**. A filter changes the rows in the PDF. Start a fresh report for a changed order or planning date.',
    ],
    see: ['production-task-trace-demand', 'report-history', 'production-task-compare-reports'],
  },
  {
    goal: 'plan',
    lesson: 'book-start',
    title: 'Build and check a production binder',
    summary:
      'Select the units, match each checklist to its serial and check the finished PDF before printing.',
    example:
      'SO1 has two units. They use the same model but have different serial numbers. You need one Book with the right pages for each unit.',
    words: ['Production Book', 'Serial number', 'Work Order', 'Verified original'],
    terms: 'print book binder production checklist missing pages pdf reprint serial',
    steps: [
      [
        'Choose the units',
        'Open **Production → Book Builder**. Under **Select by**, choose **Sales Order** and select SO1. In **Reviewed units**, compare both serials, quantities and the planning date. Remove any extra unit.',
      ],
      [
        'Check the contents',
        'Open the components for each unit. Check the Work Orders and drawings. In **Book options**, check **Production checklist** and confirm that both units have a matching template. Read every warning before deciding to continue.',
      ],
      [
        'Check the saved pages',
        'Choose **Build PDF** for the file. Under **Production checklists**, choose **Preview** for the second serial. Read the printed serial on the page itself. Use **Next match** for a repeated number. Check the first unit too.',
      ],
      [
        'Keep the original',
        'Under **Generated Book PDF**, use **Open PDF** to check the order of the pages. Use **Save PDF** for a copy. Keep the Book job ID in case you need to check the result.',
      ],
      [
        'Print only when ready',
        'For paper, choose **Print → View print groups**. Check the printer, copies, paper and finishing. Choose **Print Book** once. Compare each group with the actual pages.',
      ],
    ],
    outcome:
      'Each serial has its own checklist in the reviewed Book. The job ID connects the saved file and any print submissions to this preparation.',
    fix: [
      'A checklist is missing',
      'Check the model and template before continuing. Clearing **Production checklist** omits every checklist in this Book. If the reply to Print is missing, check **Book history → Check print status**, the queue and the actual pages first.',
    ],
    see: [
      'book-components',
      'book-print',
      'checklist-match',
      'books-task-compare',
      'recovery-task-binder',
    ],
  },
  {
    goal: 'plan',
    lesson: 'work-order',
    title: 'Print a separate Work Order for a component',
    summary:
      'Use the quantity you intend to make. Add a second packet only when the child assembly needs one.',
    example:
      'The request is for three UTLN-TEST assemblies. Each needs ten COMP-TEST components. In this example the shop must make all thirty components.',
    words: ['Work Order', 'BOM', 'Assembly', 'Verified original'],
    terms: 'individual manual quantity component packet copies print duplicate reprint',
    steps: [
      [
        'Check for existing work',
        'In **Production → Work Orders**, check **Review captured Work Orders** for overlap with a Book or an earlier request. Confirm why a separate packet is needed.',
      ],
      [
        'Add the parent',
        'Choose **Search assemblies** and select UTLN-TEST. Confirm its description. Enter **3** in **Manual quantity** and choose **Add**.',
      ],
      [
        'Check the child',
        'Expand **Components**. The requirement for COMP-TEST is 3 × 10 = **30**. Compare stock and existing work first. For this example choose **Add component**. Verify the proposed quantity.',
      ],
      [
        'Inspect both packets',
        'Under **Review captured Work Orders**, check the parent quantity of 3 and child quantity of 30. Resolve drawing issues. Choose **Generate retained PDFs**, then **View combined PDF**.',
      ],
      [
        'Choose the paper copies',
        'Choose **Print packet group** and check earlier submissions. **Copies per packet** controls the number of paper sets. Review the printer and finishing before sending.',
      ],
    ],
    outcome:
      'The two packets show 3 and 30. A second paper copy has the same quantities. Printing alone gives no one permission to start a job.',
    fix: [
      'A reply is missing',
      'On the original computer use **Check saved request** or **Check status** for the existing job. Check the print history, queue and physical pages before sending another group.',
    ],
    see: [
      'packet-components',
      'packet-print',
      'production-task-check-book',
      'production-task-verify-sheet',
    ],
  },
  {
    goal: 'plan',
    lesson: 'mrp-task-priority',
    title: 'Hand a shortage to the next shift',
    summary:
      'Choose which part needs attention first. Leave a reason, an owner and a time to check again.',
    example:
      'Seven seals are short for a December 28 build. With a ten-day lead, the latest start shown is December 18.',
    words: ['Lead time', 'Need-by date', 'To Make'],
    terms: 'short parts missing late shortage follow up next shift priorities overdue',
    steps: [
      [
        'Sort by time',
        'In **Production → Shortages**, choose **Sort by latest start**. Enter December 18 in **Start by**. Look at undated work separately.',
      ],
      [
        'Keep a comparison',
        'Open **Plan review**. Check the date and policy before choosing **Mark plan reviewed**. This replaces your earlier comparison for the whole plan, including rows outside the filter.',
      ],
      [
        'Assign the next check',
        'Open the seal. In **Demand and supply**, confirm the order, quantity and date. Choose the **Responsible role**, **Next step** and a future **Next check (local)**. Add a **Shift note** such as “Confirm seven seals by Dec 28”. Choose **Save follow-up**.',
      ],
      [
        'Check again',
        'Use **Refresh Inventory** when new information arrives. In **Plan review**, compare **Changed since review** with **Team follow-ups**. Resolve the follow-up only once the team has finished the task.',
      ],
    ],
    outcome:
      'The next shift can see the shared follow-up. Your own earlier plan stays available for comparison until you replace it.',
    fix: [
      'The shortage dropped but the supplier has not called',
      'Compare demand, incoming quantities and dates. The order may have shrunk. A smaller shortage alone cannot confirm delivery.',
    ],
    see: ['route-shortage', 'plan-list', 'delivery-risk'],
  },
  {
    goal: 'plan',
    lesson: 'use-planning',
    title: 'Test a finish date before promising it',
    summary:
      'Try a different receipt date or work calendar. Save the comparison so another planner can check it.',
    example:
      'Seals arrive Friday. A job needs two working days on one bench. The bench is closed Saturday and Sunday.',
    words: ['Scenario', 'Work center', 'Lead time', 'Booking'],
    terms: 'capacity schedule calendar holiday bench scenario what if date finish',
    steps: [
      [
        'Choose the demand',
        'In **Production → Planning**, check the planning day. Use **Find** and select the demand. Leave the test dates blank first. Choose **Run comparison** and check the materials and lead source.',
      ],
      [
        'Describe the bench',
        'In **Work centers**, name the bench and its owner. Set capacity to one job and select Monday through Friday. For this single bench, check **Assign all unassigned jobs** and choose **Add work center**. With several benches, check **Assign by part**. Each choice affects every job for that part.',
      ],
      [
        'Compare the dates',
        'Choose **Run comparison** again. Read **Daily capacity**. With no other booking, Friday is day one and Monday is day two. Check which component, closure or other job explains any wait.',
      ],
      [
        'Try an earlier receipt',
        'Follow **Waiting on** to the seals. With Purchasing access, open **Test receipt** on the eligible line. Enter the quantity needed and Thursday’s date. Choose **Stage receipt**, then **Run comparison**. If the option is missing, ask the buyer to check the open supply. Confirm the bench is free Thursday and Friday before promising a date.',
      ],
      [
        'Save the evidence',
        'In **Review & history**, name the proposal and give the reason. Choose **Save draft**. Reopen it in **Saved scenarios**. Check the revision and **Decision history**.',
      ],
    ],
    outcome:
      'You can show the original Monday finish and the conditions needed for Friday. A saved comparison leaves the supplier order and bench bookings unchanged.',
    fix: [
      'The bench is still busy on Friday',
      'Check existing firm bookings, other selected jobs and closed days. Rerun after each change. If the source changed, refresh it before saving a new revision.',
    ],
    see: ['receipt-planning', 'save-planning'],
  },
];
