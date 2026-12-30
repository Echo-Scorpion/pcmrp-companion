import type { Guide } from './guide';

export const productionTasks = [
  // RP1 and RP2
  {
    id: 'production-task-trace-demand',
    page: 'reports',
    title: 'Trace assembly demand by order and see how many can start',
    summary:
      'Find which Sales Orders need a shared assembly, which component limits starts and when more is due.',
    terms:
      'trace demand where did total come from order breakdown split contributions unassigned material limit bottleneck buildable stock assigned incoming supply late PO shortage',
    steps: [
      [
        'Find the shared assembly',
        'In **Production Reports**, enter the **Sales Orders** together. Use **Search rows** to find the part, then choose **View components** on its row. The search narrows what you see without reallocating stock.',
      ],
      [
        'Reconcile the total',
        'In **Order breakdown**, read **Required** and **To make** separately. Here SO1 needs four and SO2 needs two. The six on **Report row** already include both. Count **Unassigned to selected orders** once and leave it unassigned. Supply allocated outside this selection belongs to other demand.',
      ],
      [
        'Find the limiting part',
        'Under **Material limit**, look for **Limits starts**. Six assemblies need twelve clips. Eight clips assigned to these builds support four whole starts. Check every limiting component before promising a quantity.',
      ],
      [
        'Check the next receipt',
        'Read the purchase order, line, quantity and date under **Incoming supply**. PO7 line 2 could cover the four missing clips, but its expected date falls after the need date. Follow up on timing before counting on the last two assemblies.',
      ],
    ],
    outcome:
      'You can explain the six requested and the four that materials could support now. The estimate excludes labor and reserves no stock.',
    tip: 'If a saved calculation has no breakdown, run a fresh calculation for the same orders and unit types. Keep the old result for comparison.',
    related: ['production-task-compare-reports', 'production-report', 'route-shortage'],
  },
  // RP3
  {
    id: 'production-task-compare-reports',
    page: 'reports',
    title: 'Compare saved report revisions and check print history',
    summary:
      'Compare two printed versions of a production report. Check filters, explain missing rows and verify the receipt for a saved PDF.',
    terms:
      'compare saved reports printed revisions baseline differences changed rows why did a row disappear selection filters search text missing parts print evidence previous shift list history',
    steps: [
      [
        'Choose the later report',
        'In **Production Reports**, select the completed PDF under **Generated reports**. Check its orders and time. For a saved table or preparation, open **Previous calculations**.',
      ],
      [
        'Set the starting point',
        'Open **Compare saved reports**. Choose the earlier version as **Baseline report** and select **Compare rows**. The Sales Orders or root parts and unit types must match. If the scope differs, choose another baseline.',
      ],
      [
        'Check the filters first',
        'Compare part types, the manufacturing filter and search text on both sides. Here the search changed from PART-002 to PART-003. A saved PDF includes only the rows chosen for output. An older search marked unknown leaves the reason uncertain.',
      ],
      [
        'Read from baseline to selected',
        'Here PART-003 was added and PART-002 was removed because the search changed. For a changed row, compare **Required** for demand and **Eligible on hand** for stock. **To make** reflects the full allocation. Check for a different source, policy or planning date.',
      ],
      [
        'Verify the printed copy',
        'Use **View PDF** to match the selected original to the sheet. Choose **Check print history** in its print panel. If the panel is hidden, **Print report** opens it for the saved PDF. Compare the printer, copies and receipt with the pages in hand.',
      ],
    ],
    outcome:
      'Both originals stay intact. You can explain which rows changed and what Windows recorded for the selected PDF.',
    warning:
      'A Windows submission leaves physical output unconfirmed. Check the printer before sending another copy.',
    related: ['production-task-trace-demand', 'report-history', 'production-report'],
  },
  // WO1
  {
    id: 'production-task-check-book',
    page: 'work-orders',
    title: 'Check a Book for duplicate work and explain a separate request',
    summary:
      'Compare the build, revision and quantity before you prepare more work. Keep a reason for an intentional repeat.',
    terms:
      'already included duplicate work order overlap overlapping packets same build revision earlier Book top up repeat extra run separate request repair',
    steps: [
      [
        'Find the earlier packet',
        'In **Work Orders**, add the assembly and requested quantity. Under **Check earlier Book packets**, choose a **Recent Book on this device** or open **Look up a Book by ID**. Enter the Book preparation or PDF job ID and choose **Check Book**.',
      ],
      [
        'Confirm the build',
        'Use **Build for this manual request** to match the packet number, Sales Order and unit parts. The same assembly can appear on different builds. A packet listing several units covers the entire group. Check another Book separately if needed.',
      ],
      [
        'Decide whether to proceed',
        'Compare **Book · rev** and **Manual · rev**. Here the Book includes two at R1 and the request is for three at R1. Stop if the earlier packet already covers the work. Resolve a missing order or uncertain revision with the lead before continuing.',
      ],
      [
        'Explain an intentional repeat',
        'If the repair needs three additional assemblies, choose **Mark this run as a separate request**. Enter the reason without staff details. Check that three is still correct before choosing **Generate retained PDFs**.',
      ],
      [
        'Check the saved reason',
        'Find the earlier packet number and reason under **Generated PDFs**. Check **Release and progress** before handing off the packet. If the connection is unavailable, confirm the release with dispatch.',
      ],
    ],
    outcome:
      'The separate request keeps the three you entered. Companion never subtracts the two automatically.',
    related: ['work-order', 'book-components', 'production-task-verify-sheet'],
  },
  // WO2, WO3 and WO4
  {
    id: 'production-task-verify-sheet',
    page: 'work-orders',
    title: 'Verify a printed Work Order and check the remaining good pieces',
    summary:
      'Match a sheet to a released job, check good units still needed and trace a material return back to its issue.',
    terms:
      'verify sheet ID traveler reprint inspect job packet release authorized routing dispatch last confirmed operation progress shift handoff how many good pieces left remaining scrap replacement in process outstanding pick issues issued returns returned movements evidence',
    steps: [
      [
        'Look up the sheet',
        'In **Work Orders**, open **Verify a printed Work Order**. Enter the complete **Work Order sheet ID**, including the last three packet digits, then choose **Verify sheet**. For older sheets without an ID, reopen the saved PDFs in **Work Order history** and check **Release and progress**.',
      ],
      [
        'Match the release',
        'Compare the part, revision and packet quantity to the sheet. With dispatch connected, check the job state, release, routing revision and target. Open **Released routing**. If the details disagree or the sheet says preparation only, stop and check with dispatch.',
      ],
      [
        'Hand off the operation',
        'Check **Last confirmed** and its time. Here operation 20 is Weld. Five good units against a target of eight leave three good units needed. Two in process and one scrapped do not count as good. One replacement is still pending a decision.',
      ],
      [
        'Check what remains to pick',
        'Expand **Component requirements and movements**. With verified movements, use **Job required** for the balance. The packet lists sixteen clips. The job needs ten. Six issued and one returned leave five outstanding.',
      ],
      [
        'Follow a return',
        'Choose **Movements** on the component. Find the return and use **Go to** beside the original issue. Check both quantities and posting times. This lookup records no movement, labor or output.',
      ],
    ],
    outcome:
      'You can tell the next shift which operation was confirmed, how many good pieces remain and which picks have evidence.',
    warning:
      'Printing or looking up a sheet never releases work. Use **Refresh verification** if the check expires. If dispatch or movement records are unavailable, treat the figures as unknown and confirm them before proceeding.',
    related: ['production-task-check-book', 'packet-components', 'packet-print'],
  },
] as const satisfies readonly Guide[];

export const productionTasksCaptions = {
  'production-task-trace-demand': [
    'In Production Reports, enter both Sales Orders so the shared assembly appears in one calculation.',
    'Search rows for PART-002. The filter keeps the original allocation.',
    'Open the components for PART-002 to see why six are needed.',
    'SO1 needs four and SO2 needs two. Together they account for all six on the report row.',
    'One unit of supply is assigned outside these orders. Leave it out of this total.',
    'Material limit shows how many whole assemblies the assigned stock can support now.',
    'We can only start four. Six assemblies need twelve clips and eight are assigned.',
    'PO7 line 2 lists four more clips after the need date. Check timing before promising the other two starts.',
  ],
  'production-task-compare-reports': [
    'Select the later completed PDF under Generated reports. Check the orders and time.',
    'Open Compare saved reports to keep the selected PDF in place.',
    'Choose the earlier PDF as the baseline. Match orders or root parts and unit types.',
    'Choose Compare rows to read from the baseline to the selected report.',
    'Check filters first. Here the search text changed.',
    'The earlier report searched for PART-002. The selected report searched for PART-003.',
    'One row appeared and one disappeared. The filter explains why. Check stock separately.',
    'Check print history for the selected PDF before considering a reprint.',
    'Windows recorded the submission. Match the printer and copy count to the physical pages.',
  ],
  'production-task-check-book': [
    'For a request of three, enter the job ID of the Book that might already cover the work.',
    'Choose Check Book to look for the assembly in that saved Book.',
    'The revision matches. Confirm which build the request belongs to before deciding.',
    'Choose packet 1 for SO1 and check the listed unit part.',
    'The same build has two at R1 in the Book and three at R1 in this request. Stop if this repeats the work.',
    'This repair needs three additional assemblies. Mark this run as a separate request.',
    'Explain why the extra run is needed. Leave staff details out of the reason.',
    'Generate retained PDFs only after confirming the full quantity of three.',
    'The saved reason links this run to the earlier Book packet.',
    'Dispatch is disconnected here. Confirm release with dispatch before starting work.',
  ],
  'production-task-verify-sheet': [
    'Find the WO code for the packet. A reprint refers to the same saved packet.',
    'In Work Orders, open Verify a printed Work Order.',
    'Enter the complete sheet ID. The last three digits identify the packet.',
    'Choose Verify sheet. Looking up a sheet never releases work.',
    'Match the assembly, revision R1 and packet quantity of eight to the paper.',
    'With dispatch connected, check JOB-87, release REL-3, routing ROUTE-42 and the target of eight.',
    'Open Released routing to check the operation sequence and work centers.',
    'Weld at CELL-2 is the last confirmed operation. Check the time before handing off.',
    'Five good pieces leave three still needed. Two in process and one scrapped do not count as good.',
    'One replacement is pending. Check the decision before making another piece.',
    'The packet lists sixteen clips. The job needs ten. Six issued and one returned leave five outstanding.',
    'Open Movements to see the issue and return for this component.',
    'Follow the return back to its original issue.',
    'Check six on ISSUE-5 and one on RETURN-6 against their posting times.',
    'Refresh an expired check. If evidence is unavailable, confirm the figures with dispatch.',
  ],
} as const satisfies Record<(typeof productionTasks)[number]['id'], readonly string[]>;
