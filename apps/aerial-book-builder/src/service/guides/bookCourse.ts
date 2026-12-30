import { prepareCourse } from './course';

export const bookCourse = prepareCourse({
  id: 'course-book',
  page: 'books',
  title: 'Build and check a production Book for one aerial',
  summary:
    'Take sales order SO1 through the parts list, fix a missing section and inspect a ten-page review PDF. Reopen the original after a drawing changes.',
  terms:
    'full course worked example make production Book from sales order checklist audit packet shipout work order shortage missing drawing reprint recover job SO1 UTLN-TEST',
  chapters: [
    {
      title: 'Match the order to the aerial',
      detail:
        'In **Book Builder**, keep **Select by** on Sales Order. Find **SO1** for Demo Equipment. Open its line items and match **UTLN-TEST** before checking the order. Confirm one selection. The order was due October 7 and the review uses October 8. Tell the planner about the delay.',
      cues: [
        'Open Book Builder. Our job is to prepare a review copy for one aerial on sales order SO1.',
        'Check Select by. Use Sales Order when you have the customer order number.',
        'Find SO1. Searching narrows the list. The checkboxes decide what goes into the Book.',
        'Read the customer and date. Demo Equipment wanted this unit on October 7.',
        'Open the small arrow for the order. One order can have several lines.',
        'Match UTLN-TEST to the unit on the job sheet. A similar description can belong to another order.',
        'Select SO1. Companion starts preparing a review while you stay on this screen.',
        'Check Selected sales orders. Remove an extra number here before you review the packet.',
        'Confirm the unit above the review. This is the aerial that will get the checklist.',
        'The planning date is October 8. The job is already late. Tell the planner before promising a date.',
      ],
    },
    {
      title: 'Find out why two parts are short',
      detail:
        'Open **Unit readiness**. The welded frame and its bracket are both short. Under **Book components**, collapse the list and reopen **ASSY-FRAME**. Two frames are required and one is on hand, leaving one to make. That frame needs two **FAB-001** brackets. One bracket is available, leaving one short. Keep Force WO off.',
      cues: [
        'Open Unit readiness. A warning here asks for a check. It does not release any work.',
        'Check the inventory date first. An older count may miss a delivery or a change in demand.',
        'Find the two short parts under UTLN-TEST. Write down ASSY-FRAME and FAB-001.',
        'Close readiness so you can trace both numbers through the parts in this Book.',
        'Hide selection for more room. This leaves SO1 selected.',
        'Check the counts. Two short parts and one Work Order can both be correct.',
        'Collapse all to see the parts that go directly into the aerial.',
        'Read across ASSY-FRAME. Two frames are required. One is on hand. Net need is one.',
        'Open the arrow beside the welded frame to see what goes into that one new frame.',
        'FAB-001 is the cut bracket. We need two brackets for the frame, with one on hand and one short.',
        'Leave Force WO clear. A Work Order already covers the frame. Forcing one cannot add stock.',
        'Check Force WO impact to see whether anyone added a packet by hand.',
        'There are no forced Work Orders here. The frame is included because the Book needs one.',
      ],
    },
    {
      title: 'Catch a missing Shipout list',
      detail:
        'Check **Book options**. Keep the production checklist for this aerial. Try clearing **Shipout** in this practice review, then use **Check sections** and **Departures only**. The two columns show the missing list. Restore Shipout in Book options and confirm **Matches**. A note alone would leave the list out.',
      cues: [
        'Open Book options. The choices here change which pages go into the next review.',
        'Keep Production checklist on. Each aerial needs its own matching template.',
        'Try a common mistake in this practice review. Clear Shipout because the order has no separate kit.',
        'The section count falls to five. Shipping still needs its sheet, even for a check with no kit.',
        'Close Book options. Wait for Companion to finish preparing the changed review.',
        'Open Check sections to compare the proposed pages with the usual packet.',
        'Turn on Departures only. This keeps just the units with a difference.',
        'Open UTLN-TEST. The difference is Missing Shipout.',
        'Compare Usual with This Book. The first column includes Shipout. The second leaves it out.',
        'An exception would explain an intentional change. A note cannot restore the missing page.',
        'Return to Book options to fix the choice itself.',
        'Select Shipout again. Keep the other page choices as they were.',
        'Close the options and wait for the new review. Changing sections replaces the old preview.',
        'Check sections once more on the corrected review.',
        'Look for Matches beside UTLN-TEST. This checks the sections, so still read every warning.',
      ],
    },
    {
      title: 'Build one review PDF and keep its job number',
      detail:
        'Review the **REFERENCE-SHEET** warning. This example allows an internal review copy without that reference sheet. Stop if a required drawing is missing. When it is appropriate to proceed, acknowledge the warning and choose **Build PDF**. Verify ten pages and keep the **Current job** number from Book history.',
      cues: [
        'Read the warning. REFERENCE-SHEET is missing. If a required drawing is absent, stop and get it corrected.',
        'Build PDF is blocked until you review the warning. A section match cannot clear it.',
        'Only this training copy may omit the reference sheet. Accept for review. Do not release it to the floor.',
        'Print would start the paper workflow. We only need one PDF to check the packet.',
        'Choose Build PDF once. Wait for the saved result before trying anything else.',
        'Check Book PDF. This example has ten pages, including the Work Order and its drawing.',
        'Open Book history while the completed PDF is still selected.',
        'Keep the full Current job number. This identifies the saved PDF, even after another review.',
        'Close history. You can use that number again without creating a second Book.',
      ],
    },
    {
      title: 'Check the checklist and the audit sheet',
      detail:
        'Under **Production checklists**, match **UTLN-TEST** and preview pages 4–5. Choose **Fit page** to see the whole form. Page 4 is the production checklist. Page 5 is its audit sheet. Page 6 starts the bill of materials. Use **Return to checklist** to find the start again. Check page 4, then choose **Close** to leave the preview.',
      cues: [
        'Under Production checklists, match the serial. Pages four and five belong to this aerial.',
        'Choose Preview for UTLN-TEST. This reads the original PDF that was just built.',
        'Check the page range above the paper. An audit sheet can share the same checklist entry.',
        'Choose Fit page to see the whole sheet, including the order number and footer.',
        'Page four is the production checklist. Read back SO1 and UTLN-TEST before checking any boxes.',
        'Choose Next page to inspect the attached sheet.',
        'Page five is the audit sheet for the same unit. Keep both pages together for review.',
        'With focus on the paper, press Page Down to see what follows the audit.',
        'Outside the selected checklist means you have reached another section.',
        'Page six is the top-level bill of materials. It lists the two frames that go into the aerial.',
        'Choose Return to checklist. This jumps back to the first page for this unit.',
        'Check page four again before closing. You can reopen the preview from the same saved Book.',
      ],
    },
    {
      title: 'Check a drawing change and recover the original',
      detail:
        'Choose **Compare with current**. A separate review finds one changed frame drawing. Confirm the change with the person who owns the drawing before using either copy. Open the new review and check that warnings need a fresh decision. In **Book history**, enter the original PDF job number and choose **Open job**. Save that copy for review only.',
      cues: [
        'Before using an older Book, choose Compare with current. This creates a separate review.',
        'Read the totals. One drawing changed. No quantity changed. A parts count alone would miss it.',
        'Follow the change to ASSY-FRAME in packet one. The two file fingerprints differ.',
        'A difference tells you the file changed. Ask the drawing owner which revision is right for this job.',
        'Keep the original job number separate from this new preparation number.',
        'Choose Open new review to see the latest inputs before deciding what to use.',
        'The warning is unchecked again. Each review needs its own decision. Leave this one pending.',
        'Open Book history. We need the first copy for comparison, without building or printing it again.',
        'Enter the job number you kept when the ten-page PDF appeared.',
        'Choose Open job. This retrieves the original using that exact number.',
        'Confirm the current job matches the number you entered. The first PDF still has ten pages.',
        'Choose Save PDF to keep a review copy. Pick a destination you can find again.',
        'Check the save message. Keep this copy out of production until the drawing question is settled.',
      ],
    },
  ],
  practice:
    'Find the checklist for UTLN-TEST in the example. Which two pages belong together? If the frame drawing changes but the quantity stays at two, how would you find the first PDF again?',
  check:
    'Keep pages 4 and 5 together. Page 6 begins the bill of materials. Use Book history and the first PDF job number to open the original. Confirm the drawing revision before any release.',
  outcome:
    'One ten-page review PDF is saved. Its original job number still works after a second review identifies a changed drawing.',
  warning:
    'This training packet is for review only. Stop for any missing required drawing, unclear revision or wrong unit. Acknowledging a warning does not fix it.',
  related: [
    'book-start',
    'books-task-readiness',
    'book-components',
    'books-task-packet-choices',
    'book-print',
    'books-task-compare',
  ],
});
