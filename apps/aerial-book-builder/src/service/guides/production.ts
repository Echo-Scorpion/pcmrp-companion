import type { Guide } from './guide';

export const production: Guide[] = [
  {
    id: 'book-start',
    page: 'books',
    revision: {
      number: 2,
      step: 'Check the checklist setting',
      note: 'Review checklist availability before preparing the selected units.',
    },
    title: 'Make a Book from sales orders or aerials',
    summary: 'Select one or several orders, check the preview and remove a selection.',
    terms:
      'S/O SO build book prepare add aerial order number multiple shift picker select print groups blank preview missing checklist template',
    steps: [
      [
        'Choose how to start',
        'Open **Production → Book Builder**. Under **Select by**, choose **Sales Order** to work from orders or **Aerial part number** to select by model.',
      ],
      [
        'Choose the units',
        'Check sales orders in the list. For aerials, choose **Search aerials**, type part of a number or description and select the matches. Choose **Done**. You can also paste numbers into the selection field.',
      ],
      [
        'Check the selection',
        'Read the selected numbers. Hold Shift when checking the end of a range to select several adjacent rows. Uncheck an extra row or use **Clear selection** to start over.',
      ],
      [
        'Check the checklist setting',
        'Choose **Production checklist** to see the setting in **Book options**. Each selected aerial needs a matching template. If one is missing, correct the template setup or explicitly clear the checkbox to omit every checklist in this Book. Review the updated preview.',
      ],
      [
        'Review the Book',
        'The preview opens as you select. Use **Hide selection** for more room. Confirm the packets, quantities and planning date. Wait for **Reviewed units** before making final print choices.',
      ],
    ],
    outcome:
      'The preview covers the units you selected. You can check components and decide which Work Orders to include.',
    tip: 'If the preview cannot load, check the connection and the numbers first. When the order list changes, reselect the current orders before retrying.',
    related: ['book-components', 'book-print', 'connection'],
  },
  {
    id: 'book-components',
    page: 'books',
    title: 'Check subassemblies and force a Work Order',
    summary: 'Inspect a branch and use Force WO when stock already covers the need.',
    terms:
      'force WO even enough stock include always zero to make expand branch sub BOM components show details edit type',
    steps: [
      [
        'Open the right packet',
        'In **Book Builder**, make a selection and check the unit at the top of the bill of materials. Use **Next packet** to inspect a different unit.',
      ],
      [
        'Follow a branch',
        'Expand the arrow by an assembly. **Expand top level** opens only the first level. **Expand all** opens branches on the loaded component pages. Choose **Next components** to see more.',
      ],
      [
        'Check the requirement',
        'Use **Show Details** to see the part information. Check the part number and required quantity. To correct its shared type, use the type badge if your role allows it. Wait for updated quantities.',
      ],
      [
        'Include the Work Order',
        'After review is ready, check **Force WO** beside a part you want included even with zero net need. Confirm the choice in **Work Order choices** before printing. Uncheck the part to undo it.',
      ],
    ],
    outcome:
      'The chosen Work Order belongs to this Book. Future Books still follow their own selections and quantities.',
    tip: 'Force WO does not change inventory. A part type change applies to the shared part wherever Companion uses it.',
    related: ['book-start', 'book-print', 'assign-type'],
  },
  {
    id: 'book-print',
    page: 'books',
    revision: {
      number: 2,
      step: 'Preview a production checklist',
      note: 'You can now check a saved Book by serial, including the audit pages in a print group.',
    },
    title: 'Save, print or recover a Book',
    summary: 'Choose PDF or paper, review missing drawings and check a print that stopped.',
    terms:
      'failed print book restart retry printer copies staple history lost unconfirmed paused recover group warning production checklist preview serial audit',
    steps: [
      [
        'Review warnings',
        'In **Reviewed units**, confirm quantities and drawings. Read each listed issue. If the job needs a missing drawing or fresher data, correct that first. Choose **I accept these warnings** only when it is appropriate to proceed.',
      ],
      [
        'Preview a production checklist',
        'After **Build PDF** or **Print**, find the serial under **Production checklists** and choose **Preview**. Print groups include any attached audit pages. In a combined PDF, verify the serial on the page. Choose **Next match** or focus the PDF and use Page Up and Page Down to browse.',
      ],
      [
        'Keep a PDF',
        'Choose **Build PDF** for a file. Under **Generated Book PDF**, choose **Open PDF** to inspect the result or **Save PDF** to choose a destination.',
      ],
      [
        'Print the Book',
        'For paper, choose **Print**, review **View print groups**, then select the printer and copies. Check stapling for that printer before choosing **Print Book**.',
      ],
      [
        'Recover a request',
        'Open **Book history** and select the job or enter its ID. Choose **Check print status** on the original computer. This only reads the record. If no matching group appears, check the Windows queue and paper first. Verify the printer, copies and stapling. Choose **Send original request** only if you still need the pages.',
      ],
      [
        'Check before resuming',
        'Compare the submitted groups with the Windows printer queue and actual pages. If paused, use **Continue unstarted groups** for the groups that have yet to be sent.',
      ],
    ],
    outcome: 'You have a saved PDF or a print submission you can trace to the original Book job.',
    warning:
      'A print receipt confirms a submission. Check the printer before sending another copy.',
    related: ['printer', 'book-start', 'connection'],
  },
  {
    id: 'production-report',
    page: 'reports',
    title: 'Generate a production report PDF',
    summary: 'Filter orders or root parts and print all matching rows across pages.',
    terms:
      'production reports manufacture only print order report save pdf filtered totals root part numbers',
    steps: [
      [
        'Set the scope',
        'Open **Production → Production Reports**. Start **New Report** if a previous result is open. Select **Sales Orders** or **Root parts**. Pick orders or enter numbers separated by commas or new lines.',
      ],
      [
        'Choose the units',
        'Check the planning date. Keep **Unit types** empty for all units, or select specific types. Wait for the calculated rows.',
      ],
      [
        'Check the rows',
        'Use **Search rows**, **Needs manufacturing only** and the type filter to narrow the report. Check **Filtered totals** and the row count. Every matching row across all pages goes into the report.',
      ],
      [
        'Generate the file',
        'Choose **Generate PDF**. If the source has warnings, review them before continuing with **Generate original PDF**. Choose **View PDF** to inspect the result or **Save PDF** to keep a copy.',
      ],
      [
        'Print when needed',
        'Choose **Print report**, select the Windows printer and copies, review any printer options, then choose **Send to printer**. Check the printer before requesting another copy.',
      ],
    ],
    outcome:
      'The generated report retains the rows and quantities you reviewed. For newly changed orders, start a fresh report.',
    related: ['report-history', 'printer', 'work-order'],
  },
  {
    id: 'report-history',
    page: 'reports',
    title: 'Reopen or remove a production report',
    summary: 'Restore a removed report and check whether a previous print reached Windows.',
    terms:
      'delete remove restore hide reports history generated PDF reconnect selected report missing print queue',
    steps: [
      [
        'Find the saved report',
        'Open **Production Reports → Report history**. Check **Generated reports** for PDFs or **Previous calculations** for earlier selections. Open the result you need.',
      ],
      [
        'Check its status',
        'If the job is still running, choose **Check status**. If a print reply was lost, check print history, the Windows queue and the actual pages before sending another copy.',
      ],
      [
        'Remove or restore',
        'With the right report selected, choose **Remove from history**. To bring it back, expand **Removed reports** and select **Restore** for that entry.',
      ],
    ],
    outcome:
      'The history reflects your choice. Removing a report does not cancel an earlier print submission.',
    related: ['production-report', 'printer'],
  },
  {
    id: 'work-order',
    page: 'work-orders',
    title: 'Create a Work Order with a manual quantity',
    summary:
      'Find an assembly, inspect components and generate a packet for the amount you specify.',
    terms:
      'assembly missing parts decal individual work orders manual quantity make weld type list assembly search',
    steps: [
      [
        'Find the assembly',
        'Open **Production → Work Orders**. Enter an **Assembly part number** and choose **Use part**, or choose **Search assemblies** and search by part number, description or assembly type.',
      ],
      [
        'Set the quantity',
        'Check the description. Compare suggested replenishment with the job you intend to run. Enter your **Manual quantity** and choose **Add**. Repeat for other assemblies.',
      ],
      [
        'Review the components',
        'Expand a selected assembly. Direct component quantities reflect your manual quantity. Check the source date and any missing drawings or skipped parts. Correct the selection before generating.',
      ],
      [
        'Generate the packets',
        'Review any warnings and confirm only if the preparation is usable. Choose **Generate retained PDFs**. Use **View** or **Save** on an individual packet, or **Print packet group** to select the printer and quantities.',
      ],
      [
        'Check a saved request',
        'If the reply is missing, reconnect on the same device. Match the assembly or packet to the unconfirmed request, then choose **Check saved request**. For an existing job use **Check status**. If the result is still uncertain, keep the request and check with support before starting another.',
      ],
    ],
    outcome:
      'The PDFs retain the quantities and packet order you chose. Look under **Work Order history** on this device to reopen them.',
    tip: 'Only items marked Assembly in pc/MRP appear in assembly search. If you see only a few decals, clear the type filter and verify the missing item in Inventory. Changing its Companion part type alone cannot make it an assembly.',
    related: ['route-shortage', 'printer', 'stock-detail'],
  },
  {
    id: 'route-shortage',
    page: 'shortages',
    revision: {
      number: 2,
      step: 'Check the reason',
      note: 'Delivery risks includes late supply even when the planned shortage is zero.',
    },
    title: 'Open a shortage in MRP or Work Orders',
    summary:
      'Follow the destination assigned to the part type, or open Inventory for the same part.',
    terms:
      'shortages route production part type visibility destination filter open purchasing mrp missing hidden',
    steps: [
      [
        'Choose a part type',
        'Open **Production → Shortages**. Check the planning date and source time. Use **Part types** and the search field to narrow the list.',
      ],
      [
        'Check the reason',
        'Choose **Why this quantity?** on a row to inspect demand, stock and incoming supply. Open **Delivery risks** when shown to check covered builds with late or unknown dates. Choose a part number to inspect Inventory.',
      ],
      [
        'Continue the task',
        'Use the action in **Open in** to follow the destination set for this type. For MRP, check the part filter and clear it to see the whole list. For Work Orders, confirm the assembly and enter your quantity.',
      ],
      [
        'Return or adjust routing',
        'Choose **Back** to return. If a type or destination is missing, ask a user with permission to review its visibility and destination under **Settings → Part types**.',
      ],
    ],
    outcome:
      'You can move directly from a shortage to its next task. MRP and Shortages can show different types for the same planning run.',
    related: ['work-order', 'part-types', 'stock-detail'],
  },
];
