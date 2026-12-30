import type { Chapter } from './handbook';

export const engineering: Chapter[] = [
  {
    goal: 'design',
    lesson: 'parts',
    title: 'Check for a duplicate before adding a part',
    summary:
      'Give a distinct item its own number. Check what will happen to quantities if you change a unit.',
    example:
      'You need a stainless bracket. A steel bracket has almost the same description. The supplier sells five per pack, but Stores counts individual brackets.',
    words: ['Part number', 'Stock unit', 'Preliminary', 'ECN'],
    terms: 'new inventory item edit duplicate part type master change unit each pack',
    steps: [
      [
        'Search both lists',
        'In **Engineering → Parts**, look in **Inventory** and **Preliminary parts**. Search by number and then description. Compare the material, unit, status and any supplier reference you can see.',
      ],
      [
        'Choose a starting point',
        'If the stainless part exists, open it. Otherwise choose **New part** or **Duplicate part** from a similar item. Give the new bracket its own unused number and a description that says stainless. Explain why it is distinct when asked.',
      ],
      [
        'Check the unit',
        'Check **pc/MRP class**, **Part type**, **Stock unit** and **Location**. Here the stock unit is **EA**. A pack of five is a purchasing choice. On an existing part, review **Affected quantities** before a unit or class change.',
      ],
      [
        'Keep the proposal',
        'Choose **Save preliminary**. Reopen the number under **Preliminary parts**. Once the fields and evidence are correct, use **Submit for review**. Look for the number under **ECNs → Parts**.',
      ],
    ],
    outcome:
      'The proposal identifies the stainless bracket in eaches. Wait for verified release and a fresh Inventory capture before relying on the new number.',
    fix: [
      'An existing quantity has no clear unit',
      'Keep the Preliminary open for review. Verify the old quantity and conversion first. Use **Refresh comparison** after the source is corrected.',
    ],
    see: ['engineering-task-check-parts', 'external-part', 'approve-ecn'],
  },
  {
    goal: 'design',
    lesson: 'edit-bom',
    title: 'Change one component on an assembly',
    summary:
      'Find the exact position on the bill of materials and enter the quantity for one parent.',
    example:
      'A frame needs two right brackets. The left side uses a similar bracket. A job for three frames will need six right brackets.',
    words: ['BOM', 'Occurrence', 'Usage per parent', 'Preliminary'],
    terms: 'replace edit components change quantity bill of materials new parent revision',
    steps: [
      [
        'Check the parent',
        'Open **Engineering → BOM Editor → Find BOMs**. Find the frame and check the build date and revision. For a new parent without a BOM, use **New BOM**, choose the parent and create a Preliminary.',
      ],
      [
        'Find the right side',
        'In **Components**, compare item number, reference and description. On the right bracket, choose **Replace part number** and look up the replacement. Check its stock unit.',
      ],
      [
        'Enter two per frame',
        'Set **Usage per parent** to **2** and choose **Apply replacement**. Check the right side, the unchanged left side and the effective dates. Six is the total for this job. Putting six on the line would call for eighteen.',
      ],
      [
        'Review the difference',
        'Check **BOM comments**. Add a save description and choose **Save Preliminary**. Use **Review & submit…** to compare each change. Check the date and serial scope before **Submit for review**.',
      ],
    ],
    outcome:
      'One changed line calls for two brackets per frame. The saved version can be checked in **ECNs → Awaiting approval**.',
    fix: [
      'The wrong side changed',
      'Use **Undo** for the last edit. Recheck the item and reference before reapplying it. If a component is pending, use **Component approvals → Trace blockers** before submitting.',
    ],
    see: ['new-bom', 'inline-component', 'bomcopy-task-blockers', 'review-bom', 'material-impact'],
  },
  {
    goal: 'design',
    lesson: 'bom-report',
    title: 'Export a BOM and check every level',
    summary:
      'Choose direct components, every position or one total per part. Check repeated parts before you share the workbook.',
    example:
      'Three frames each need two panels. Each panel uses four bolts. One extra bolt goes directly on each frame. Stores needs the total. Engineering wants to see where each bolt goes.',
    words: [
      'BOM',
      'Assembly',
      'Occurrence',
      'Usage per parent',
      'Exploded BOM',
      'Extended',
      'Stock unit',
    ],
    terms:
      'Excel spreadsheet workbook XLSX export BOM BOM levels one level nested child assembly depth path roll up rolled up extended usage consolidated quantity repeated parts',
    steps: [
      [
        'Check the starting assembly',
        'Open the frame in **Engineering → BOM Editor**. Verify the part, revision and working edits. **Components** shows the direct lines. Here you should see two panels and one bolt per frame. A workbook of the open level can include unsaved edits.',
      ],
      [
        'Set the size of the build',
        'Choose **Quantities & reports**. Set **As of** to the build date. Enter **3** for **Build quantity**. Check **Include Preliminary child BOMs** only when you intend to use those drafts. Read any warnings about the calculation.',
      ],
      [
        'Choose the right report',
        'Under **Report**, choose **Single-level BOM** for direct lines. Choose **Exploded BOM** for every position, including the bolts inside the panels. Follow the **Path** column from the frame to the panel to the bolt.',
      ],
      [
        'Do the multiplication',
        'Three frames need **6 panels**. Six panels use **24 bolts**. The frame line adds **3 bolts**. Read **Extended** on both bolt rows and compare **Unit**. Keep both paths. Removing a repeated part number would lose a real need.',
      ],
      [
        'Check the total for Stores',
        'Choose **Consolidated quantities**. Look for **27** under **Proposed total** and **EA** under **Stock unit**. Compare the source total before sharing. Use the exploded report again when Engineering needs the separate paths.',
      ],
      [
        'Verify the workbook',
        'With the right report showing, use **Preview** next to **Export Excel**. Check the worksheet and row count. Choose **Save workbook**. In the saved file, check **Review details** for the assembly, source revision, date and build quantity. Compare the bolt quantities with the report.',
      ],
    ],
    outcome:
      'Engineering can trace 24 and 3 to two different positions. Stores sees 27 bolts for three frames. Exporting makes a copy and leaves the BOM unchanged.',
    fix: [
      'You see only three bolts',
      'Check the report. A single level leaves out the bolts under the panels. Choose **Exploded BOM** and check the date and child revision. Resolve a missing branch or a loop warning before using the total.',
    ],
    see: ['export-excel', 'excel-preview', 'bomreview-task-design', 'bomcopy-task-build-date'],
  },
  {
    goal: 'design',
    lesson: 'copy-assembly',
    title: 'Put Spanish decals on just the second panel',
    summary:
      'Copy only the branch that changes. Decide whether the design is reusable or belongs to one serial.',
    example:
      'A model uses the same panel at positions 1 and 2. Only the second panel needs Spanish decals. Other units must keep the original design.',
    words: ['BOM', 'Occurrence', 'Serial number', 'ECN'],
    terms:
      'shared branch reusable design duplicate serial only no serial link variant copy decal panel',
    steps: [
      [
        'Decide who will use the copy',
        'For a reusable design, choose **Duplicate** on the captured BOM in **Find BOMs**. Enter a new root number and description. For only one unit, start with **Copy assembly** and choose **Only** for the verified serial.',
      ],
      [
        'Separate position 2',
        'In the reusable example expand the shared parts. Choose **Separate** at position 2, then **Continue in Copy assembly**. Check **Reusable design · No serial link**. Position 1 should still use the original panel.',
      ],
      [
        'Replace by path',
        'In **Marked branches**, 2.1 means the first line under panel 2. Check the reference and stock unit. Enter the Spanish decal in **Replacement part** and press **Enter**. Repeat for 2.2 and 2.3 if all three must change.',
      ],
      [
        'Number the new assemblies',
        'Choose **Number assemblies**. Verify the new root. Give the panel at position 2 a new number and description. The unchanged panel at 1 keeps its number.',
      ],
      [
        'Prove the scope',
        'Choose **Review copy**. Compare **Selected substitutions** and the unchanged positions. Check the other parents keeping the original panel. Choose **Save draft**, enter the reason and use **Submit one ECN** when ready.',
      ],
    ],
    outcome:
      'The new root and second panel have new numbers. The first panel and other parents keep the old BOM. One change notice covers the proposal.',
    fix: [
      'Both panels need new numbers',
      'Return to the positions. Check for edits on a path starting with 1. Remove the unwanted change and review both branches again before saving.',
    ],
    see: ['bomcopy-task-shared-positions', 'copy-branch', 'duplicate-bom', 'where-used'],
  },
  {
    goal: 'design',
    lesson: 'bulk-replace',
    title: 'Replace a component on several BOMs',
    summary:
      'Account for every position. Keep deliberate exceptions visible while you review the change.',
    example:
      'Three frames use the same washer. Two need the new washer. The third is an older model that must keep its original part.',
    words: ['Occurrence', 'Usage per parent', 'Preliminary', 'ECN'],
    steps: [
      [
        'Find every use',
        'Open **Engineering → Bulk Changes → Replace a component**. Enter the old number in **Component to replace** and the new one in **Replacement component**. Choose **Find affected occurrences**.',
      ],
      [
        'Choose the two positions',
        'Read the parent, item and current usage on all three rows. Select only the two new frames. Enter **Replacement usage** in the new unit for one parent on each selected row.',
      ],
      [
        'Check the proposal',
        'Review the reason and effective date. Choose **Stage selected replacements**. Under **Review change sets**, compare Before and Proposed. Account for the skipped older model.',
      ],
      [
        'Check each saved parent',
        'An authorized reviewer can enter a reason and choose **Approve and apply to Preliminary**. Open both Preliminaries in **BOM Editor**. Check quantities and dates before sending each for review.',
      ],
    ],
    outcome:
      'Two working BOMs carry the proposed washer. The older model keeps the original. Each changed parent still needs its release review.',
    fix: [
      'A parent changed after the preview',
      'Reopen its current BOM and rerun the preview. Match the item and reference again. A row number alone can point to a different part after an edit.',
    ],
    see: ['engineering-task-track-replacements', 'where-used', 'review-bom'],
  },
  {
    goal: 'design',
    lesson: 'import-bom',
    title: 'Import a worksheet without doubling a BOM',
    summary: 'Preview spreadsheet rows and decide which repeated positions belong on the drawing.',
    example:
      'A worksheet lists two supports and a bolt. One support is already on the BOM. The drawing really does call for a second support.',
    words: ['BOM', 'Occurrence', 'Preliminary'],
    steps: [
      [
        'Confirm the destination',
        'Save any work on the parent. In **Engineering → Bulk Changes → Import a spreadsheet**, confirm the part number and revision.',
      ],
      [
        'Load the rows',
        'Use **Part Number** and **Quantity** as headers. Choose the worksheet or paste the cells. Keep **Append components** to retain the current lines. Choose **Preview import**.',
      ],
      [
        'Read each flag',
        '**Exact match** points to an existing position. **Prior import** points to an earlier change set. **Repeat in sheet** identifies another incoming row. Compare the two support locations with the drawing.',
      ],
      [
        'Count the additions',
        'Leave the existing support skipped. Choose the distinct position option for the second support only. Include the new bolt if its unit and quantity match. Expect two additions and one skip.',
      ],
      [
        'Stage and review',
        'Check the reason and effective date before **Stage import for approval**. In **Review change sets**, compare the proposal. After approval to the Preliminary, inspect the parent in **BOM Editor**.',
      ],
    ],
    outcome:
      'The proposed BOM contains two supports and the new bolt. Staging leaves the released BOM unchanged.',
    fix: [
      'All rows look familiar',
      'Check earlier change sets before staging anything. If the sheet is already present, leave the rows skipped. **Replace all direct components** removes current lines from the proposal.',
    ],
    see: ['engineering-task-repeat-import', 'review-bom', 'revision-history'],
  },
  {
    goal: 'design',
    lesson: 'approve-ecn',
    title: 'Review a change and verify its release',
    summary:
      'Follow one engineering change notice through a correction, a decision and the next Inventory capture.',
    example:
      'Item 020 is the right bracket. Its quantity should be two. The designer moved it from position 2 to position 1 while fixing the proposal.',
    words: ['ECN', 'Revision', 'Pending', 'Capture'],
    terms: 'approval decline declined close return correction release verify pc/MRP lost reply send status bulk select multiple batch',
    steps: [
      [
        'Find the proposal',
        'In **Engineering → ECNs → Awaiting approval**, choose the record type. Find the parent and revision. Check the submitter, reason, date and changes against the drawing.',
      ],
      [
        'Close an unwanted change',
        'For a pending part, BOM or assembly copy that should end here, choose **Decline ECN**, explain why and **Confirm decline**. Find it under **Declined**. The approved record stays in place. Check any newer draft for declined edits before proceeding.',
      ],
      [
        'Return one clear question',
        'If the quantity is wrong, choose **Return for correction**. Select the position, item and reference. Choose **Field to correct**, state the expected quantity and reason, then **Return to preliminary**.',
      ],
      [
        'Compare the new version',
        'On resubmission open **Correction history**. Compare **Original** and **Current**. Follow item 020 and its right-side reference to position 1. Check the quantity of two, record the evidence and choose **Resolve correction**.',
      ],
      [
        'Make a separate decision',
        'Check all remaining questions and **Release destination**. Only an authorized reviewer should approve an intended change. Read the action label. **Approve** can leave delivery pending.',
      ],
      [
        'Review several ECNs together',
        'Select the intended rows or use **Select loaded**. Open **Review selected** and **Show proposed changes** for each item. Confirm the count. One stale decision cancels the whole request. Eligible BOMs follow automatic delivery rules. Release parts and assembly copies separately.',
      ],
      [
        'Verify delivery',
        'Choose **Refresh queue**. Look under **Released** for **Verified in pc/MRP**. Check the next source capture separately to see when planning uses the revision.',
      ],
    ],
    outcome:
      'The correction history explains the moved line. The release status shows whether the approved change reached its destination.',
    fix: [
      'The reply disappeared',
      'Look under **Released** first, then **Awaiting pc/MRP**. Use **Check release again** when offered. Save the reference and any differences for Engineering before repeating a delivery.',
    ],
    see: ['engineering-task-resolve-corrections', 'release-status', 'bomreview-task-production'],
  },
  {
    goal: 'design',
    lesson: 'drawings',
    title: 'Check a drawing before using a saved PDF',
    summary:
      'Find the sheet for this part and serial. Compare the published revision with the copy on your computer.',
    example:
      'You saved drawing D-07 revision B. Engineering has since published C. You need to know which revision covers today’s serial.',
    words: ['Revision', 'Serial number', 'Print inclusion'],
    steps: [
      [
        'Find the part',
        'Open **Engineering → Drawings**. While connected choose **Refresh library**. Under **Published drawings**, enter the exact part number and choose **Find publication**.',
      ],
      [
        'Check the sheet',
        'Check the effective date and serial scope. Choose **View published PDF** and read the drawing number and revision on the page. A similar filename can belong to a different sheet.',
      ],
      [
        'Compare the saved copy',
        'In **Shared library → Saved copies**, check **Last successful check**, **Saved reference** and **Published drawing**. If C applies, choose **Keep revision C**. For a first copy, use **Keep offline** and wait for **Saved offline**.',
      ],
      [
        'Open the right revision',
        'On the intended row choose **Open saved original**. Confirm that D-07 and the expected revision are printed on the sheet. Check again when you reconnect.',
      ],
    ],
    outcome:
      'You know which revision applies. When C is saved, the earlier B copy remains available for reference.',
    fix: [
      'Only a filename match appears',
      'Use **Check part → Check revision** to check approval. If the correct publication is missing or the check failed, reconnect or ask Engineering before using the file.',
    ],
    see: ['vault-task-saved-copies', 'vault-task-publish-drawing', 'vault-files'],
  },
  {
    goal: 'design',
    lesson: 'vault-files',
    title: 'Tell a Vault version from an approved drawing',
    summary:
      'Use your own Autodesk access to inspect a file. Compare the specific version with Companion.',
    example:
      'Two folders contain a valve drawing with the same name. A newer check-in is still marked Work in Progress.',
    words: ['Version', 'Revision', 'Print inclusion'],
    steps: [
      [
        'Check your account',
        'In **Engineering → Vault**, choose **Sign in with Autodesk** or **Use open Vault** if the connected client is available. Verify the server, Vault and account shown before searching.',
      ],
      [
        'Compare the files',
        'In **Files**, use **Search Vault**. Try *valve* & *cab* to require both words. Check the folder, filename and extension. Open **File details → Version history**.',
      ],
      [
        'Read the state',
        'Compare version, revision, check-in comment and lifecycle state. A newer version can still be in work. If the state is unknown, verify it with Engineering.',
      ],
      [
        'Compare the intended version',
        'Open its **Properties** and load every page. Choose **Compare with Companion**, enter the exact part number and choose **Compare**. Verify both part and drawing numbers. Close the details and **Disconnect** when finished.',
      ],
    ],
    outcome:
      'You can identify the exact file and version you compared. Use the approved drawing check separately before relying on a print.',
    fix: [
      'The connection drops',
      'Reconnect to the same account and Vault. Repeat the search deliberately. Check the folder again. Missing or ambiguous number properties can leave the file unlinked.',
    ],
    see: ['vault-task-match-file', 'vault-access', 'vault-versions', 'drawings'],
  },
];
