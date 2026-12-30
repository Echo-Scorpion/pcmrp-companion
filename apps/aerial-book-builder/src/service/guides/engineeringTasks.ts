import type { Guide } from './guide';

export const engineeringTasks = [
  // BU2
  {
    id: 'engineering-task-repeat-import',
    page: 'bom-bulk',
    title: 'Check whether a BOM worksheet was already imported',
    summary:
      'Keep existing lines, skip repeats and add a second position only where the drawing calls for one.',
    terms:
      'same spreadsheet twice yesterday Excel pasted duplicate rows repeated import prior import exact match unit changed skip append distinct position double quantity',
    steps: [
      [
        'Check the destination',
        'Open the parent in **BOM Editor**. In **Bulk Changes**, choose **Import a spreadsheet**. Paste the cells with headers or choose the worksheet. Keep **Append components** when the current positions must stay.',
      ],
      [
        'Compare each row',
        'Choose **Preview import**. Check the parent, revision and existing count. **Exact match** points to an existing position. **Prior import** points to an earlier change set, which may still be staged. **Repeat in sheet** points back to another incoming row.',
      ],
      [
        'Decide which positions to add',
        'Leave a repeated line unchecked to skip it. A changed quantity or unit needs investigation. Check the drawing and Inventory before using that line. In the example, the drawing calls for a second support with the same usage. Choose **Append row 3 as a distinct position** for that support only.',
      ],
      [
        'Check the count before staging',
        'Confirm the number to append and the number skipped. Review the flags, enter the reason and effective date, then choose **Stage import for approval**. If every row was already included, leave them skipped and close the import.',
      ],
    ],
    warning:
      'Appending leaves the existing usage in place. To correct a quantity on an existing line, edit that position in the BOM. Changing a worksheet unit does not convert the quantity.',
    outcome:
      'The new position and the extra support are staged. The repeated row and the row with the wrong unit stay out of the change.',
    related: ['import-bom', 'engineering-task-track-replacements', 'edit-bom'],
  },
  // BU1, BU3 and EC2
  {
    id: 'engineering-task-track-replacements',
    page: 'bom-bulk',
    title: 'Trace skipped replacements and find the first plan using a new BOM',
    summary:
      'Account for every occurrence in a change set and follow a parent from its applied revision to planning.',
    terms:
      'where used skipped service parts stale substitution holdout missed occurrence decision history applied preliminary reversed undo change set later work different revision verified awaiting capture inventory not updated released first matching plan',
    steps: [
      [
        'Account for every use',
        'In **Bulk Changes**, choose **Review change sets** and expand the replacement by its effective date. Compare the totals with the original search. In this example, nine staged uses, two skipped uses and one stale use account for all twelve.',
      ],
      [
        'Read the exceptions',
        'Match the parent, item and reference. Two service positions keep the original clip for the same reason. The stale parent needs a fresh comparison. When staging your own replacement, enter the new usage for each selected position and explain the skipped positions.',
      ],
      [
        'Follow the applied revision',
        'Open **decision history** to see who staged and applied the set. Each parent then follows its own ECN. Check **Later work** for a different revision. Expand a returned submission to read the original correction. Reversing an eligible Preliminary leaves verified releases in history.',
      ],
      [
        'Check Inventory separately',
        'Open the ECN link for the applied revision. Compare **Verified in pc/MRP** with **Planning visibility**. If a match is pending, wait for Inventory to update and choose **Refresh queue**. The existing verification stands. Do not send it again.',
      ],
      [
        'Identify the first matching plan',
        'Expand **First plan** for the planning date, policy, capture and source generation. Check whether the current planning selection has changed since that first match. A later timestamp alone cannot show which revision a plan used.',
      ],
    ],
    outcome:
      'You can explain each exclusion and identify which parent still needs correction, verification or a matching planning capture.',
    related: [
      'bulk-replace',
      'review-bom',
      'release-status',
      'engineering-task-resolve-corrections',
    ],
  },
  // PT1 and PT2
  {
    id: 'engineering-task-check-parts',
    page: 'parts',
    title: 'Check for duplicate parts and review a stock unit change',
    summary:
      'Compare a new number with saved and released parts, then check stock, open orders and parent usage before editing.',
    terms:
      'possible duplicates replacement number different part number same description vendor supplier reference existing part preliminary matching parts each EA box pack unit of measure pc/MRP class part assembly affected quantities on hand open PO parent BOM missing factor master changed stock received location changed',
    steps: [
      [
        'Look for the same item under another number',
        'In **Parts**, start **New part** or **Duplicate part**. Enter the proposed number and description. If you have purchasing access, add the supplier reference. Compare each candidate’s description, status and unit. A pack can contain several individual parts.',
      ],
      [
        'Choose the right number',
        'For a different part, answer **Why is this a distinct part?** If a reviewer returns the proposal under a replacement number, check the matches again for that number. If the existing number is right, choose **Cancel** and open it from **Inventory** or **Preliminary parts**.',
      ],
      [
        'Read the original quantities',
        'Change **Stock unit** or **pc/MRP class** to see **Affected quantities**. Check each balance, open supply and demand line, and parent position in its original unit. A class change can also change whether planning expands the BOM.',
      ],
      [
        'Keep unresolved work as a Preliminary',
        'Choose **Valid unchanged** only for quantities that remain correct as written. Explain how you checked them. If a balance, unit or factor is missing, save the Preliminary and arrange a source check. Use **Refresh comparison** after the correction. Review the latest values before submitting.',
      ],
      [
        'Resume after the master changes',
        'Reopen the saved number. Compare **Original**, **Preliminary** and **Current master**. Choose **Review current master** to keep the latest master values and carry over other edits. Recheck stock and open orders after any receipt. Enter an overlapping change again only if it still applies.',
      ],
    ],
    warning:
      'Changing EA to BOX leaves every number unchanged. Stop if the change would turn a requirement for two individual brackets into two boxes.',
    outcome:
      'The part stays under the correct number. A saved Preliminary can wait for evidence without entering the approval queue.',
    related: ['parts', 'where-used', 'engineering-task-resolve-corrections'],
  },
  // EC1 and EC3
  {
    id: 'engineering-task-resolve-corrections',
    page: 'ecns',
    title: 'Find a waiting ECN and resolve a correction on a moved BOM line',
    summary:
      'See who can act next and follow the right bracket when two identical part numbers change positions.',
    terms:
      'waiting time age overdue queue longest wait actionable first next role blocked component waiting on part child BOM approved awaiting release release operator returned to preliminary correction request comment field occurrence repeated bracket item moved deleted replaced resubmit resolve approval blocked',
    steps: [
      [
        'Separate reviews from blocked work',
        'In **ECNs → Awaiting approval**, choose **Actionable first**. Read the wait and next role. Use **Longest wait** to check older work. A Preliminary waiting on a component stays outside the approval count.',
      ],
      [
        'Find the person who can unblock the parent',
        'Open the named part or BOM. A submitted child needs an approver. An approved child opens under **Awaiting pc/MRP** for the release operator. After verification, wait for source capture. Clear the search and return to **Awaiting approval** to review another ECN.',
      ],
      [
        'Point a question at the exact item',
        'When a submitted change needs work, open **Return for correction**. On a BOM, select the occurrence by position, item and reference, then choose **Field to correct**. On a part, use **Add field correction**. Write one request per issue and give the reason before choosing **Return to preliminary**.',
      ],
      [
        'Check the resubmission',
        'Open the revised ECN. In **Correction history**, compare **Original** and **Current**. In this example, the right bracket moved from position 2 to position 1. Item 020 still identifies the right side. A deleted or replaced occurrence needs its own decision.',
      ],
      [
        'Record only the answer you checked',
        'Compare the proposed quantity with the drawing. Enter your evidence in the resolution for the original position and choose **Resolve correction**. Confirm the reviewer’s note and remaining open count. Check every other question before making a separate approval decision.',
      ],
    ],
    outcome:
      'Each correction keeps its own original target and review history. The revised submission remains available for an authorized approval when all questions are resolved.',
    related: [
      'approve-ecn',
      'revision-history',
      'engineering-task-check-parts',
      'engineering-task-track-replacements',
    ],
  },
] as const satisfies readonly Guide[];

export const engineeringTasksCaptions = {
  'engineering-task-repeat-import': [
    'With FAB-001 open, choose Import a spreadsheet in Bulk Changes.',
    'Paste the worksheet with its headers. The Unit column lets you spot a change in how an item is counted.',
    'Preview the rows against this parent before appending anything.',
    'Four rows came in. Only the new position is selected for append so far.',
    'Row 2 is already on this BOM. Leave it unchecked.',
    'Row 4 says BOX. Inventory says EA. Skip that row while you check the unit.',
    'The drawing calls for a second support. Confirm only row 3 as a distinct position.',
    'Check the revised total. Two positions will be added and two skipped.',
    'Acknowledge the flagged occurrences after checking each one.',
    'Explain why the extra support belongs on the BOM. Check the effective date.',
    'Stage the reviewed positions for approval.',
    'Keep the change set number for the next person reviewing this sheet.',
  ],
  'engineering-task-track-replacements': [
    'Open Review change sets in Bulk Changes to check a replacement already applied to Preliminaries.',
    'Select the set by date and parent count. This replacement affected five BOMs.',
    'Account for all twelve uses. Nine were staged, two skipped and one marked stale.',
    'The service position keeps its original clip. Read the reason beside the item number.',
    'This parent changed after the comparison. Check its BOM again before trying another replacement.',
    'Open the decision history to see who staged and applied the set.',
    'Read the reviewer’s reason and the time of the decision.',
    'Three parents reached planning. One awaits capture and one was returned for correction.',
    'Check Later work separately. A new save can differ from the revision in this set.',
    'Expand the returned submission for FAB-005.',
    'The note identifies the left guard clip count. Follow that question on the returned BOM.',
    'Open the verified ECN for FAB-004, the parent still awaiting a planning capture.',
    'pc/MRP has verified the release. Inventory has yet to confirm a matching plan. Do not send it again.',
    'After Inventory updates, refresh the queue to check the same release.',
    'Compare the first matching capture with the verification time. This capture followed thirty minutes later.',
    'Open First plan to identify the planning date, policy and source used for that calculation.',
    'Use the publication cursor and capture ID to identify the exact evidence behind this plan.',
  ],
  'engineering-task-check-parts': [
    'In Parts, choose New part to check a request for another bracket number.',
    'Enter the proposed number.',
    'Enter the description from the request.',
    'If available, enter the supplier reference to check for a match under another name.',
    'The Preliminary uses packs. The released bracket uses each. Check which item the request means.',
    'This request refers to the released bracket. Cancel the new number.',
    'Open FAB-001 to check the existing part.',
    'The requested change from EA to BOX needs a quantity review.',
    'Read the original balance. Changing the label leaves the number unchanged.',
    'Check the open purchase lines in their original units.',
    'This parent uses two individual brackets. Two boxes would change the requirement.',
    'Save a Preliminary while the unit question is open. Leave incompatible quantities unchecked.',
    'The saved number lets you resume the review after checking the source.',
    'A delivery has arrived since this save. Reopen the same Preliminary.',
    'The master moved from A1 to B2. Compare both locations with the saved proposal.',
    'Choose Review current master to keep the new location and carry over the proposed unit.',
    'Check the balance and remaining supply. The receipt changed both, so review the quantities again.',
  ],
  'engineering-task-resolve-corrections': [
    'Start with Actionable first in the ECN queue.',
    'This Preliminary is waiting for a component. Select it to inspect the dependency.',
    'The child BOM is approved and waiting for release. The parent is still outside the approval count.',
    'Open PUMP-BRACKET to find the approved revision.',
    'The release operator can take the next step under Awaiting pc/MRP.',
    'Clear the component search to see other submissions.',
    'Go back to Awaiting approval.',
    'Choose the frame that has waited three days for an Engineering approver.',
    'The stock unit was checked separately. The quantity question still needs an answer.',
    'The original question points to the right bracket at position 2, item 020.',
    'Item 020 moved to position 1. The revised quantity is two.',
    'Record the drawing and the quantity you checked for that exact occurrence.',
    'Resolve this correction on the resubmitted BOM.',
    'Check the open count and retained decision before considering approval.',
  ],
} as const satisfies Record<(typeof engineeringTasks)[number]['id'], readonly string[]>;
