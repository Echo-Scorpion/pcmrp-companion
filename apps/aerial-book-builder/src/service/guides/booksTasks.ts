import type { Guide } from './guide';

export const booksTasks = [
  {
    id: 'books-task-readiness',
    page: 'books',
    title: 'Can I print if a unit is still a Part?',
    summary:
      'See why a unit needs attention, keep your selection and check which warnings need an answer.',
    terms:
      'BK1 unit readiness needs attention advisory skip bypass warnings print anyway blocked assembly still a Part Engineering missing component shortage availability unknown',
    steps: [
      [
        'Check the selected units',
        'In **Book Builder**, select your orders or aerials. Open **Unit readiness** to see the Inventory date, each unit and its need date. When some units need attention, **Needs attention only** narrows the list without changing your Book.',
      ],
      [
        'Read the reason',
        'In SO1, the plan shows COMP short for UTLN-TEST. If an order lists the same unit twice, check the need date. Readiness follows the earliest matching line. UTLN-HELD is still a Part. Ask Engineering to check its assembly. **Availability unknown** means the plan cannot confirm supply.',
      ],
      [
        'Keep the order selected',
        'You can skip **Unit readiness** or close it and continue with the same selection. Readiness is advisory. It never releases work or requires an extra click to print.',
      ],
      [
        'Check the Book itself',
        'Look under **Reviewed units** for **Review before building**. Check any missing drawings or source warnings. If the job needs a missing drawing, stop and correct it. Choose **I accept these warnings** only when it is appropriate to proceed.',
      ],
    ],
    outcome: 'Your selected units stay in the Book. The usual print checks still apply.',
    related: ['book-start', 'books-task-packet-choices', 'book-print'],
  },
  {
    id: 'books-task-packet-choices',
    page: 'books',
    title: 'Explain a missing Shipout list or an extra Work Order',
    summary: 'Compare sections with your usual set and see which sheets Force WO added.',
    terms:
      'BK2 BK3 check sections usual set model defaults departures save exception missing Shipout list Force WO impact already needed paths extra packet zero net need',
    steps: [
      [
        'Choose a reference for the model',
        'On a regular Book, choose **Check sections** and expand the unit. Compare **Usual** with **This Book**, including the Work Order and Shipout types. Choose **Use as my usual set** only if these choices are typical for the model. **Use Book defaults** clears that preference.',
      ],
      [
        'Find a departure',
        'After changing **Book options**, wait for the new review. Open **Check sections** again. Use **Departures only** to find differences. Expand UTLN-TEST to see that **Shipout** is missing. If that was a mistake, restore it in **Book options**.',
      ],
      [
        'Explain a one-time omission',
        'For an intentional difference, enter the reason under **Exception for UTLN-TEST**. Choose **Save exception** and check for **Exception saved**. This keeps the usual set for the next Book.',
      ],
      [
        'Trace the extra sheet',
        'If a part has **Force WO** checked, open **Force WO impact**. Follow ASSY-FRAME through both paths. LEFT already needed Work Order 1 for two. RIGHT has zero net need and gained Work Order 2. The extra sheet adds no planned demand.',
      ],
    ],
    outcome: 'You can explain why a section is absent and which Work Order was added by hand.',
    tip: 'The usual set and exception stay with your sign-in on this device. The note belongs to that unit in that review. It never creates a shipment.',
    related: ['book-components', 'books-task-compare', 'books-task-readiness'],
  },
  {
    id: 'books-task-checklist-draft',
    page: 'books',
    title: 'Preview a draft checklist revision for one model family',
    summary: 'Fill a sample for UTLN, keep UVI unchanged and save the draft on this device.',
    terms:
      'BK4 checklist preview proposed checks draft revision family assignment source audit sample unit full page local revisions copy',
    steps: [
      [
        'Check the source and family',
        'Choose **Checklist preview** on a reviewed Book. Expand the source under a model family to check the checklist and any audit file. For this example, keep UTLN selected and leave UVI unchecked. Check which family says **In draft**.',
      ],
      [
        'Fill a sample',
        'Enter D1 in **Draft revision**. In **Proposed checks**, enter “Match the sample label.” and “Record the fixture ID.” on separate lines. Pick UTLN-TEST under **Sample unit**.',
      ],
      [
        'Read the whole page',
        'Choose **Full page**. Verify the unit, order, revision and space beside each check. Use **Next sample page** for longer lists, then **Close** to return.',
      ],
      [
        'Keep the revision',
        'Choose **Save local revision**. Reopen D1 from **Local revisions** under your sign-in on this device. To try another version, choose **Copy to new draft** and give it a new revision.',
      ],
    ],
    outcome: 'D1 keeps the proposed checks and family choice. The saved revision is read-only.',
    warning:
      'This sample is for review only. Saving it cannot approve, replace or print a production checklist.',
    related: ['books-task-compare', 'book-print', 'checklist-match'],
  },
  {
    id: 'books-task-compare',
    page: 'books',
    title: 'Find one unit’s pages and compare a saved Book with current packets',
    summary:
      'Find one unit’s original checklist and audit pages, then see what changed before a reprint.',
    terms:
      'BK5 BK6 compare with current changed unchanged packets drawing quantity difference saved Book reprint unit original checklist audit sheet page range return to checklist same aerial number two orders repeated serial second packet root BOM revision unit of measure printed instructions',
    steps: [
      [
        'Find the original pages',
        'Open the generated Book from **Book history**. Under **Production checklists**, find the serial and choose **Preview**. When a page range is listed, the preview opens at its first page. Check the unit on the sheet.',
      ],
      [
        'Stay within the unit’s range',
        'UTLN-TEST spans pages 2–3 in this Book. **Next page** shows its audit sheet. Page 4 belongs to another section. **Return to checklist** takes you back to page 2. Choose **Close** to return to the saved Book.',
      ],
      [
        'Compare before reprinting',
        'Choose **Compare with current**. Companion prepares a separate review with the saved choices. Check the dates, changed and unchanged packet counts, and any unknown inputs. Follow each part path from **Saved** to **New review**.',
      ],
      [
        'Read a changed row',
        'Check the **Root BOM revision** and the **Unit of measure** for any changes. Two different SHA-256 values mean the contents differ. For **BOM instructions** or **Part comments**, check the original wording before using the packet.',
      ],
      [
        'Decide which version to use',
        'In packet 1 the drawing file changed and BUY-BOLT went from 2 required to 6. Check the revised drawing before relying on the old packet. **Open PDF** still opens the original. Choose **Open new review** to inspect the current version and its own warnings.',
      ],
    ],
    outcome:
      'You know which original pages and packet inputs to verify. The saved Book stays intact.',
    warning:
      'An unknown comparison leaves the change unresolved. Check the saved inputs and current source before retrying.',
    tip: 'Same aerial on two orders? In **Checklist preview**, choose the order and packet under **Sample unit**, then use **Open retained pages**. If the older PDF has no page ranges, open **Production checklists** and verify the order manually. A serial text match alone can point to either copy.',
    related: ['checklist-match', 'books-task-checklist-draft', 'book-print'],
  },
] as const satisfies readonly Guide[];

export const booksTasksCaptions = {
  'books-task-readiness': [
    'Select SO1 in Book Builder. One order can include several units.',
    'Two units need attention. Open Unit readiness to see why.',
    'Needs attention only filters this list. All selected units stay in the Book.',
    'UTLN-TEST is an assembly. The published plan shows a shortage of COMP.',
    'UTLN-HELD is still a Part. Ask Engineering to check it. Availability is unknown.',
    'Close the check and keep SO1 selected. You can also skip this advisory check entirely.',
    'Read the separate Book warning. If you need the missing drawing, stop and correct it.',
    'For this sample review we can proceed without that drawing. Accept warnings only after checking them.',
    'Print is available with both flags still present. The usual print checks still apply.',
  ],
  'books-task-packet-choices': [
    'In Check sections, expand a regular UTLN unit. Save its choices as your usual set only if they are typical.',
    'Open Book options to make a one-time change.',
    'For this example, clear Shipout. Wait for the Book to refresh.',
    'Open Check sections again to compare the revised Book with your usual set.',
    'Expand UTLN-TEST. Its Shipout list is missing.',
    'Read Usual and This Book side by side. Restore Shipout in Book options if it was left out by mistake.',
    'For an intentional omission, explain where the list is kept.',
    'Save the exception for this unit and review. Your usual set stays the same.',
    'Look for Exception saved beside the affected unit.',
    'This Book also has a forced part. Choose Force WO impact to see which sheets it added.',
    'On the LEFT path, two frames were needed. Work Order 1 was already in the packet.',
    'On the RIGHT path, Force WO added Work Order 2 at zero net need. The extra sheet adds no planned demand.',
  ],
  'books-task-checklist-draft': [
    'Choose Checklist preview to try a proposed revision separately from the production checklist.',
    'UTLN is in the draft. Its source includes an audit file.',
    'Leave UVI unchecked. It keeps its own checklist.',
    'Give this local draft a revision. We’ll use D1.',
    'Enter one proposed check per line. The sample fills in as you type.',
    'Choose Full page for the selected sample unit.',
    'Check UTLN-TEST, revision D1 and the writing space for each check. This page is for review only.',
    'Close the sample to return to your draft.',
    'Save the local revision under your sign-in on this device. The production checklist stays unchanged.',
    'D1 is now read-only. Choose Copy to new draft to try another version.',
  ],
  'books-task-compare': [
    'In the saved Book, choose Preview for UTLN-TEST. Its original pages are 2 and 3.',
    'The preview opens on page 2. Check the serial on the sheet and the page range above it.',
    'Choose Next page to inspect the second sheet in this range.',
    'Page 3 is the audit sheet. Use Return to checklist to go back to the first page for this unit.',
    'Close the preview to get back to the saved Book.',
    'Compare with current prepares a separate review using the saved choices.',
    'One packet changed. Three stayed the same. Check any unknown inputs before relying on the result.',
    'The file identifiers differ for the ASSY-FRAME drawing. Check the drawing itself before reprinting.',
    'Follow the path to BUY-BOLT. This packet now requires six instead of two.',
    'Open PDF still points to the original Book.',
    'Choose Open new review to inspect the current version.',
    'Review its warnings separately. An earlier acknowledgement never carries over to the new review.',
  ],
} as const satisfies Record<(typeof booksTasks)[number]['id'], readonly string[]>;
