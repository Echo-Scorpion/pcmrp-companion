import type { Guide } from './guide';

export const revisions: Guide[] = [
  {
    id: 'review-bom',
    page: 'bom-editor',
    title: 'Submit a Preliminary BOM for review',
    summary: 'Save a working version and send the reviewed changes to the ECN queue.',
    terms:
      'preliminary submit for review proposal approval missing disabled grayed out review and release proposed changes',
    steps: [
      [
        'Save the current work',
        'In **BOM Editor**, check the parent and component list. Supply an optional **Save description** and choose **Save Preliminary**. Wait for the saved version.',
      ],
      [
        'Open the review',
        'Choose **Review & submit…** or **Review** in BOM tasks. Compare each changed item, quantity, comment and other proposed field with the source. Return to Components to correct a mistake, then save again.',
      ],
      [
        'Check the reason and date',
        'Use the automatic change summary or add a reason in your own words. Expand **Effective date and serial scope** and verify the effective date. Enter a serial only when the change is specific to one unit.',
      ],
      [
        'Submit once',
        'Choose **Submit for review**. Use **Open ECNs** or open **Engineering → ECNs**, then check the number and Preliminary version under **Awaiting approval**.',
      ],
    ],
    outcome:
      'The saved version is now in the review queue. The reviewer can see the actual differences, the reason and the submitter.',
    tip: 'If Submit is unavailable, check for unsaved edits, an empty component list or a submission already in the queue. View access alone cannot submit changes.',
    related: ['approve-ecn', 'revision-history', 'edit-bom'],
  },
  {
    id: 'approve-ecn',
    page: 'ecns',
    title: 'Review and approve an ECN',
    summary: 'Check a proposed part or BOM change and verify that pc/MRP received it.',
    terms:
      'engineering change notice ECN approval queue approve send release deliver part BOM proposal changes sign off',
    steps: [
      [
        'Find the proposal',
        'Open **Engineering → ECNs → Awaiting approval**. Use **Record type** to select Parts or BOMs. Search by part number and open the matching entry.',
      ],
      [
        'Review the differences',
        'Check the parent or part, submitter, reason, proposed fields and effective date. For a BOM, verify each item, stock unit and quantity per parent. For a Part-to-Assembly change, check whether planning should follow the BOM.',
      ],
      [
        'Confirm the destination',
        'Read **Release destination**. Check any warnings, release restrictions and dependencies. Resolve discrepancies with the submitter before approving.',
      ],
      [
        'Approve only the intended change',
        'With release permission, choose **Approve and send to pc/MRP** for an eligible change. If only **Approve** or **Approve revision** is available, read the restriction. Approval alone can leave delivery pending.',
      ],
      [
        'Verify delivery',
        'Use **Refresh queue**, then check **Released** and **Verified in pc/MRP**. If the item remains under **Awaiting pc/MRP**, inspect that record before attempting any further action.',
      ],
    ],
    outcome:
      'A verified release records that pc/MRP received the approved change. Inventory can still show the earlier capture until it refreshes.',
    warning:
      'Approve and send can update the live company immediately. Use UTEM-Practice for training and verify its name in the destination before submitting anything.',
    related: ['release-status', 'review-bom', 'parts'],
  },
  {
    id: 'release-status',
    page: 'ecns',
    title: 'Check an ECN that is still awaiting pc/MRP',
    summary: 'Recover a missing confirmation and identify a source conflict without sending twice.',
    terms:
      'maintenance window failed lost reply missed disconnected awaiting pcMRP retry release verified pending conflict unconfirmed readback',
    steps: [
      [
        'Start from the original ECN',
        'Reconnect to the shared service. Open **Engineering → ECNs** and choose **Refresh queue**. Search for the exact part and revision under **Released** first.',
      ],
      [
        'Check pending work',
        'If missing, check **Awaiting pc/MRP**. Read the date, release destination and any delivery status. If Companion is checking a reply, wait for that check. Use **Check release again** when offered.',
      ],
      [
        'Follow the next action',
        'A future effective date or a release outside the allowed scope can leave an approved change pending. For an eligible approved change, verify the destination and use the delivery action shown only after checking the previous result.',
      ],
      [
        'Handle a conflict',
        'If pc/MRP changed, open the current BOM and compare it with the saved revision. If the readback differs, retain the part number, version and displayed differences for Engineering before retrying.',
      ],
    ],
    outcome:
      'You can distinguish an approval, a pending delivery and a verified release. Check the next source capture before judging what Inventory shows.',
    warning:
      'After a network interruption, avoid making a second ECN for the same change. The first request may already have succeeded.',
    related: ['approve-ecn', 'connection', 'revision-history'],
  },
  {
    id: 'revision-history',
    page: 'bom-editor',
    title: 'Compare revisions and recover draft edits',
    summary: 'Find who changed a BOM, what changed and when a revision was approved.',
    terms:
      'history compare versions revise revision subnumber change details changed by description recover merge draft source changed',
    steps: [
      [
        'Read the history',
        'Open the BOM and choose **Revision history**. Check the saved and approved entries, who made them and the time. Expand **Change details** where available.',
      ],
      [
        'Compare two versions',
        'Choose **Compare from** and **Compare to**, then **Compare revisions**. Read changed occurrences and comments. Check the approval and verification entries separately.',
      ],
      [
        'Recover against a changed source',
        'If a newer pc/MRP source conflicts with your work, choose **Recover edits against latest BOM** where available. Under **Review recovered work**, compare your edits and the current source line by line.',
      ],
      [
        'Check the result',
        'Resolve any choices and use **Use recovered draft** only when the result is correct. Verify components and comments in the editor, save the Preliminary, then review it before submitting.',
      ],
    ],
    outcome:
      'You can identify the approved revision and trace the working saves between approvals. For example, 2.1 and 2.2 are Preliminary versions after revision 2.',
    warning: 'Check the current draft before replacing any lines with the current pc/MRP source.',
    related: ['review-bom', 'release-status'],
  },
  {
    id: 'bulk-replace',
    page: 'bom-bulk',
    title: 'Replace one component across multiple BOMs',
    summary:
      'Choose individual occurrences and enter the replacement usage separately for each parent.',
    terms:
      'bulk replacement mass change component across replace several assemblies all parents select occurrence change set staging',
    steps: [
      [
        'Find the component',
        'Open **Engineering → Bulk Changes → Replace a component**. Enter or look up the **Component to replace** and **Replacement component**. Choose **Find affected occurrences**.',
      ],
      [
        'Select each occurrence',
        'Check the parent, item and current usage for every line. Select only the intended occurrences. Enter the new **Replacement usage** per parent, checking the new unit on each line.',
      ],
      [
        'Stage the proposal',
        'Check the reason and effective date where requested. Choose **Stage selected replacements**. If a parent changed, review that BOM and rerun the preview.',
      ],
      [
        'Check the change set',
        'Open **Review change sets**. Compare Before and Proposed, read warnings, enter the decision reason and, when authorized, choose **Approve and apply to Preliminary**.',
      ],
      [
        'Review each parent',
        'Open the affected Preliminaries in **BOM Editor**. Confirm quantities, comments and dates before using the normal review and ECN process for each one.',
      ],
    ],
    outcome:
      'Only selected occurrences are staged. Applying the change set creates working BOM changes that still need review.',
    related: ['edit-bom', 'review-bom', 'import-bom'],
  },
  {
    id: 'import-bom',
    page: 'bom-bulk',
    title: 'Import component lines from a spreadsheet',
    summary: 'Preview pasted cells or a worksheet before staging a change to a Preliminary.',
    terms:
      'import BOM excel spreadsheet worksheet paste components append replace all bulk changes',
    steps: [
      [
        'Confirm the destination',
        'Open **Engineering → Bulk Changes → Import a spreadsheet**. Select the target BOM and confirm the parent part number. Save current work before importing.',
      ],
      [
        'Provide the rows',
        'Include **Part Number** and **Quantity** headers. Choose a spreadsheet and worksheet, or paste cells from Excel. Review optional columns such as Item, Reference and Unit.',
      ],
      [
        'Choose how to apply them',
        'Use **Append components** to keep current lines. Choose **Replace all direct components** only for a complete replacement. Choose **Preview import**.',
      ],
      [
        'Resolve problems',
        'Check the incoming count, existing lines, part identities, units and flagged occurrences. Correct the sheet or selection before confirming warnings. Choose **Stage import for approval**.',
      ],
      [
        'Review and submit',
        'Under **Review change sets**, check the proposed differences before approving the change to the Preliminary. Check that draft in **BOM Editor** and submit it through ECNs.',
      ],
    ],
    outcome:
      'The import can be reviewed before it changes the Preliminary. A staged import by itself does not update pc/MRP.',
    related: ['bulk-replace', 'review-bom'],
  },
  {
    id: 'drawings',
    page: 'drawings',
    title: 'Find a drawing and keep a PDF offline',
    summary: 'Preview an engineering drawing and save its original on this computer.',
    terms:
      'drawing filename PDF open preview pages view keep offline library download original folder approval publication revision saved copies',
    steps: [
      [
        'Search the library',
        'Open **Engineering → Drawings**. Choose **Refresh library** while connected. Search drawing filenames by part number or a distinctive part of the name.',
      ],
      [
        'Check the drawing',
        'Enter the exact number in **Check part** and choose **Check revision**. Expand the result for the approved drawing, its scope and the basis for Print Inclusion. **View approved PDF** opens that original. A filename candidate still needs review. Use the preview page controls for a multipage file.',
      ],
      [
        'Keep the original',
        'Choose **Keep offline** and wait for **Saved offline**. Use **Open original** for the PDF viewer or **Show in folder** to see the saved copy.',
      ],
      [
        'Recheck before use',
        'When connected, choose **Saved copies**. Compare the saved and published references and the last successful check. Choose **Keep revision** for the new revision only after checking it. The earlier original stays on this device. If a check fails, reconnect and choose **Check again**.',
      ],
      [
        'Find a published drawing',
        'Choose **Published drawings** in Drawings or on the Vault sign-in screen. Enter the exact part number and choose **Find publication**. Check the revision, effective date and serial scope before choosing **View published PDF**. Only explicitly published drawings appear here. Ask Engineering if none is available.',
      ],
      [
        'Review and publish with release permission',
        'Inspect the PDF first. Expand the part result and choose **Review selected PDF**. Enter its drawing number, revision and reason. Confirm the scope and choose **Approve drawing**. This replaces any previous approval and removes its publication. Expand the approved result and use **Review publication** to publish separately. **Review withdrawal** removes the approval and publication. Document preparation still decides which prints to include.',
      ],
    ],
    outcome:
      'You can reopen the saved file on this computer. A saved copy reflects the revision you downloaded.',
    related: ['vault-files', 'connection', 'stock-detail'],
  },
  {
    id: 'vault-files',
    page: 'vault',
    revision: {
      number: 2,
      step: 'Choose how to connect',
      note: 'The signed connector offers a direct sign-in when the Vault desktop client is closed.',
    },
    title: 'Connect to Autodesk Vault and check a file version',
    summary: 'Look up an Inventor file and confirm the folder, revision and release state.',
    terms:
      'engineering vault autodesk inventor client file files version versions revision search folder part model IDW IPT assembly IAM CAD released work in progress add-in session sign in connection',
    steps: [
      [
        'Choose how to connect',
        'Open **Engineering → Vault**. **Sign in with Autodesk** requires the company-signed connector and Vault Client 2027 components installed on this PC. Vault Client can stay closed. Use your own account in the Autodesk window. To cancel a pending sign-in, choose **Cancel** or leave the Vault page.',
      ],
      [
        'Use an existing session',
        'If you are already signed in to **Vault Client 2027** with the Companion add-in, choose **Use open Vault** instead. Approve the request in Vault and leave the client open. For either connection, check the server, Vault and account shown in Companion before searching.',
      ],
      [
        'Locate the right file',
        'Choose **Files** if the search type is shown. Open a folder or use **Search Vault** to look across folders. A search for “*valve* & *cab*” requires both terms. Check the file extension and folder path. Different folders can contain files with the same name.',
      ],
      [
        'Check version history',
        'Choose the filename to open **File details**. Compare versions, revisions, lifecycle states and check-in comments in **Version history**. History shows up to 250 versions. A newer version may still be **Work in Progress**. If the lifecycle is **Unknown**, confirm the release state in Vault.',
      ],
      [
        'Compare the Companion revision',
        'Open a version and choose **Properties → Compare with Companion**. Type the Companion part number and choose **Compare**. The reader checks the exact Part Number and Drawing Number text properties on this version. Load every property page first. Missing or ambiguous properties leave the file unlinked. Compare earlier versions separately. A matching revision does not establish print approval for the Vault file.',
      ],
      [
        'End the session',
        'Close the file details and choose **Disconnect**. If your sign-in changes, reconnect and verify the account before looking up another file.',
      ],
    ],
    outcome:
      'You have identified a file and its recorded revision. The viewer leaves the file, BOM and inventory unchanged.',
    tip: 'Use **Drawings** for drawing previews. With the current signed connector, choose a version in **Version history** to inspect its properties and links. Confirm the approved design in Vault before using it.',
    related: ['vault-details', 'vault-access', 'drawings'],
  },
  {
    id: 'vault-details',
    page: 'vault',
    title: 'Check Vault properties, linked items and item BOMs',
    summary:
      'Find an item directly or follow a file link to inspect a saved revision and its components.',
    terms:
      'vault item search find number title property properties uses where used relationship links parent component file dependency attachment revision quantity position reference excluded partial restricted unassigned no Vault Item assigned missing BOM',
    steps: [
      [
        'Find an item without a file',
        'In **Engineering → Vault**, choose **Items** beside the search box. If the selector is missing, ask for the current signed connector. Enter an item number, title or property. Join terms with **&** to require both. Results show the latest version of each item visible to your account. Choose the item number to open **Properties**.',
      ],
      [
        'Start from a file',
        'To look up a file instead, choose **Files** beside the search box and open a file. Choose **Properties** for the selected version or an earlier row in **Versions**. Check the revision, version and lifecycle before following any link.',
      ],
      [
        'Inspect the fields',
        'Use **Filter loaded properties** to find a name or value. **Show more properties** loads another page. Empty, unsupported and truncated values are marked separately.',
      ],
      [
        'Follow a link',
        'In **File details**, **Uses** shows direct dependencies and attachments. **Where used** traces direct parents. Choose the **Items** tab for linked items. In **Item details**, the **Files** tab shows linked file versions.',
      ],
      [
        'Check one level at a time',
        'Open **Uses (BOM)** to compare positions, quantities, units and references. Click an Item to open the next level. Use **Filter loaded components** to find a name, position or reference.',
      ],
      [
        'Compare the current BOM with a saved revision',
        '**Current** can include work in progress. **As saved** shows the BOM when that revision was created. In **Versions**, select a past version. **Earlier version** keeps its original snapshot. To check a component, open **Where used**, follow a parent and look for the same position, quantity and unit under **Uses (BOM)** in the same view.',
      ],
      [
        'Check a direct BOM link',
        'A **Direct BOM link** shows a relationship Vault confirmed separately. Other rows may be missing. If a **Where used** link cannot be confirmed in **Current**, check that revision in Vault before relying on the quantities.',
      ],
      [
        'Read an excluded component',
        '**No Vault Item assigned** means the row has no Item to open. It is **Excluded** from this Vault BOM. An excluded row with an Item number can still open. An older reader shows only assigned Items. For CAD references, open **Files**, choose the assembly version and select **Uses**.',
      ],
      [
        'Return to your results',
        'Choose **Back** or press **Alt+Left** to recheck the previous record. Use **Close** or **Esc** to return to the list. The first Esc clears an active filter. After minimizing, Companion checks access before restoring your filter and position in the reloaded rows.',
      ],
    ],
    outcome:
      'You have inspected the information available to your account for a specific saved version.',
    warning:
      'Partial, restricted or unavailable sections cannot establish that a component is absent. Confirm the approved production BOM separately. Browsing does not import a BOM or change pc/MRP.',
    related: ['vault-files', 'vault-access', 'find-bom'],
  },
  {
    id: 'vault-access',
    page: 'vault',
    revision: {
      number: 2,
      step: 'Check item search access',
      note: 'An unavailable Item search may reflect connector capability or permissions.',
    },
    title: 'Reconnect when Vault is disconnected',
    summary: 'Resolve a missing confirmation or a changed Autodesk session.',
    terms:
      'autodesk vault failed denied inaccessible did not answer timeout sign in connection declined closed disconnected missing setup signed connector add-in permission access item search unavailable license',
    steps: [
      [
        'Check the sign-in window',
        'For **Sign in with Autodesk**, finish signing in within three minutes in the Autodesk window. If setup or verification fails, ask your administrator to check the company-signed connector and Vault Client 2027 components on this PC.',
      ],
      [
        'Look for a confirmation',
        'For **Use open Vault**, open **Vault Client 2027** with the Companion add-in. Verify your account, wait for your folders to load, then approve the request in Vault. If you declined it or the prompt timed out, connect again.',
      ],
      [
        'Check the active session',
        'Confirm the server, Vault and username. After an interruption, reconnect with the same account and choose **Repeat file search** or **Repeat item search** for fresh results. **Dismiss** forgets the search. Changing accounts or choosing **Disconnect** clears it too. Use **Refresh Vault** to update an open list.',
      ],
      [
        'Check item search access',
        'Older add-ins support file folders, search and versions only. Ask your administrator for the current signed connector to inspect properties, links and items. If **Item search is unavailable** appears, choose **Files** to continue and ask about item service licensing and account permissions. An unavailable search tells you nothing about whether an item exists.',
      ],
      [
        'Escalate missing access',
        'If access is missing, contact the Vault administrator. Without a Vault account, ask Engineering for an approved release. Never use a shared sign-in or enter a Vault password in Companion.',
      ],
    ],
    outcome:
      'You either have a current session or the specific information needed to investigate access.',
    related: ['vault-files', 'connection'],
  },
];
