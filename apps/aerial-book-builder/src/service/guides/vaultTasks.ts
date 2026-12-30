import type { Guide } from './guide';

export const vaultTasksCaptions = {
  'vault-task-publish-drawing': [
    'Search the shared library for FAB-001. Two filenames match this part.',
    'This job calls for D-07 revision B. Preview the file marked B and check the sheet itself.',
    'Enter the part number from the job in Check part.',
    'Choose Check revision to look for an existing approval.',
    'No approval is visible. Expand the result to check which units the part applies to.',
    'Verify the approved BOM, effective date and serial range. Here the job covers serials 500 through 525.',
    'A release approver can review the selected PDF. Anyone else should check with Engineering.',
    'After checking the original, enter the drawing number. This example uses D-07.',
    'Enter the drawing revision, B. The BOM revision R1.1 belongs to a separate record.',
    'Record the basis for approving this original.',
    'Confirm that you checked the part, revision and scope.',
    'Approve drawing links this original to the part. Publication is a separate decision.',
    'Expand the refreshed result to check the approval.',
    'D-07 revision B is approved. It is still unpublished.',
    'Preview the second file. Its name says C, but Companion still marks it as a candidate.',
    'Choose View approved PDF to return to the controlled original, revision B.',
    'Several files match. Check Print Inclusion and the actual packet before printing.',
    'With release permission, review publication of the approved PDF.',
    'Record why this revision is ready for the people building these units.',
    'Confirm the part, revision and serial range only after checking them.',
    'Publish drawing makes this approved original available to authorized Companion readers.',
    'Expand the refreshed part result to verify the decision.',
    'Look for Published beside D-07 revision B. The other file remains a candidate.',
  ],
  'vault-task-saved-copies': [
    'Need the shop drawing without a Vault login? Choose Published drawings.',
    'Enter the exact part number from the job.',
    'Find publication checks what Engineering has made available in Companion.',
    'Check the drawing number, revision, effective date and serial range before opening the sheet.',
    'Open the published PDF. Here the job calls for D-07 revision B.',
    'Keep offline saves a verified copy of B on this computer.',
    'Later, when you reconnect, return to the shared library.',
    'Saved copies checks this account’s originals against the connected library.',
    'Read the last successful check time. An offline copy can be out of date.',
    'On the left, this computer still has revision B.',
    'On the right, Engineering has since published revision C. Confirm the job calls for C.',
    'Choose Keep revision C to save it separately.',
    'C is now saved. You can still open the earlier B original for reference.',
  ],
  'vault-task-match-file': [
    'Open the Inventor drawing in the Controls folder to trace its model.',
    'Uses lists the files connected to this saved drawing version.',
    'Read the relationship. The dependency points to version 8. The other entry is an attachment.',
    'Open the dependency for CAB VALVE.ipt, revision B.',
    'Check Properties on the linked version.',
    'Expand Compare with Companion. The comparison needs both Part Number and Drawing Number.',
    'Enter FAB-001 from the job in the Companion part field.',
    'Compare checks the approved drawing for this part.',
    'Version 8 is released. Its revision B matches the published drawing D-07.',
    'Open Versions to check whether the newer file carries the same revision.',
    'Inspect version 9. Its lifecycle says Work in Progress.',
    'Open the comparison on this version.',
    'Check that you are comparing the same Companion part.',
    'Compare again after changing versions.',
    'Version 9 is revision C. The approved drawing is still B. Use Published drawings for the controlled PDF.',
  ],
  'vault-task-repeat-search': [
    'Search for a cab valve. The ampersand requires both search terms.',
    'Two files have the same name. Notice the different folders.',
    'In this example, Refresh detects that the connection has dropped.',
    'The old results disappear when Vault disconnects.',
    'Sign in again with your own account. Enter credentials only in the Autodesk window.',
    'Confirm the Vault, server and user. The search stays blank until you choose to repeat it.',
    'Repeat file search checks access again. Choose Dismiss if you are finished.',
    'Check the folder on the newly returned row before opening the file.',
    'Disconnect ends the session and clears the search on purpose.',
  ],
} as const;

export const vaultTasks = [
  // DR1 and the publisher side of VA3.
  {
    id: 'vault-task-publish-drawing',
    page: 'drawings',
    title: 'Approve a drawing revision and publish it for the shop',
    summary:
      'Two PDFs match a part. Verify the original and serial range, approve the drawing and publish the controlled copy.',
    terms:
      'which drawing should I print filename candidate newer wrong print approval check revision controlled copy release unpublished publish drawing shop floor print inclusion serial range withdraw',
    steps: [
      [
        'Start with the part number',
        'In **Engineering → Drawings**, search drawing filenames for the part. Preview the intended sheet. Enter the exact part number in **Check part**, choose **Check revision** and expand the result. If no approval is visible, ask Engineering which sheet applies.',
      ],
      [
        'Verify and approve the original',
        'Match the title block, approved BOM or captured part, effective date and serial range to the job. A release approver can choose **Review selected PDF**, enter the drawing number, drawing revision and reason, then confirm the scope and choose **Approve drawing**. Replacing an approval removes the previous publication.',
      ],
      [
        'Identify a filename candidate',
        'Expand the result and check for **Approved · unpublished**. In the example, viewing the file marked C leaves revision B approved. Choose **View approved PDF** to return to B. Check the Print Inclusion explanation and the sheets in the prepared packet separately.',
      ],
      [
        'Publish the reviewed revision',
        'If you have release permission, open **Review publication** for the approved drawing. Record the reason and confirm the scope. Choose **Publish drawing**. Expand the result again and verify **Published** beside the intended drawing and revision.',
      ],
    ],
    outcome:
      'Authorized readers can look up the published original by part number. Previewing another candidate leaves this decision unchanged.',
    warning:
      'If the sheet or serial range is wrong, stop and contact Engineering. A release approver can choose **Review withdrawal**, record the reason and confirm with **Withdraw drawing**. This removes approval and publication. Previously saved PDFs remain on devices.',
    related: ['vault-task-saved-copies', 'vault-task-match-file', 'drawings'],
  },
  // DR2 and the reader side of VA3.
  {
    id: 'vault-task-saved-copies',
    page: 'drawings',
    title: 'Get a published drawing without Vault and check saved copies',
    summary:
      'Check whether a PDF saved offline has been superseded. Keep revision C alongside B when the job calls for it.',
    terms:
      'no Vault login access license published drawings shop floor release approved PDF original saved copies offline old outdated superseded replacement update keep revision last successful check',
    steps: [
      [
        'Look up the publication',
        'Choose **Published drawings** on the Vault sign-in screen or in **Engineering → Drawings**. Enter the exact part number and choose **Find publication**. If nothing is available, verify the number and ask Engineering for the published original.',
      ],
      [
        'Verify the sheet for this job',
        'Check the revision, effective date and applicable serials. Choose **View published PDF** and verify the sheet. Choose **Keep offline** if you need the original on this device. Wait for **Saved offline**.',
      ],
      [
        'Recheck on return',
        'While connected, select **Shared library → Saved copies**. Read **Last successful check** and **Library received**. Compare **Saved reference** with **Published drawing**. Expand **File reference** to compare the full file identifiers when needed.',
      ],
      [
        'Keep the replacement separately',
        'This device holds D-07 revision B. Engineering has published C. Confirm C applies to your job before choosing **Keep revision C**. Check the revision on the intended row before using **Open saved original** or **Show in folder**.',
      ],
    ],
    outcome:
      'The new copy is saved separately and B remains available for reference. This lookup uses your Companion access without opening a Vault session.',
    warning:
      'A shared library file can lack print approval. If the check fails, reconnect and choose **Check again**. Ask Engineering about missing or ambiguous references.',
    related: ['vault-task-publish-drawing', 'drawings', 'connection'],
  },
  // VA1 and the authorized file relationships in VA3.
  {
    id: 'vault-task-match-file',
    page: 'vault',
    title: 'Match a linked Vault file to the approved drawing revision',
    summary:
      'Follow a drawing dependency to its saved model. Check version 8 and the newer work in progress against the same Companion part.',
    terms:
      'which file matches approved print drawing number part number file connections linked Inventor model dependency attachment IDW IPT version 8 version 9 work in progress different revision unlinked compare with Companion',
    steps: [
      [
        'Trace the drawing dependency',
        'In **Engineering → Vault**, connect with your own authorized account. Open the drawing in **Files** and choose **Uses**. Check the relationship, revision and version before opening the dependency. An attachment can have the same filename.',
      ],
      [
        'Check the linked model',
        'Open **Properties** on the linked file version. Load every available property page. Expand **Compare with Companion**, type the part number from the job and choose **Compare**. Companion checks the exact Part Number and Drawing Number text values on that version.',
      ],
      [
        'Compare the next version',
        'Open **Versions** and choose a different version. Expand **Compare with Companion** again, verify the part number and choose **Compare**. In the example, version 8 matches revision B. Version 9 is still in progress at revision C.',
      ],
      [
        'Handle an uncertain match',
        'An incomplete property list, duplicate field or unrelated drawing cannot establish a match. Check with Engineering if the file stays unlinked. A restricted relationship can hide information even when you can read the parent.',
      ],
    ],
    outcome:
      'You can identify the saved version that matches the approved revision. Use **Published drawings** for the controlled PDF. A matching label alone cannot verify identical file contents.',
    tip: 'Companion looks up the part number you enter. The comparison runs on this device and keeps your Vault properties and identity out of the drawing lookup.',
    related: [
      'vault-task-saved-copies',
      'vault-task-repeat-search',
      'vault-files',
      'vault-details',
    ],
  },
  // VA2.
  {
    id: 'vault-task-repeat-search',
    page: 'vault',
    title: 'Repeat an interrupted Vault search after reconnecting',
    summary:
      'Recover a file or item search after a dropped connection and check the fresh results under your own account.',
    terms:
      'lost my search connection dropped recover interrupted repeat file search repeat item search retry last query reconnect same user account missing results dismiss',
    steps: [
      [
        'Recognize a dropped connection',
        'If a lookup or **Refresh** reports a disconnect, the old rows disappear. Companion can offer to repeat a submitted search while it stays open. Reopen folders and selected versions yourself. Retype any search you had yet to submit.',
      ],
      [
        'Confirm your own sign-in',
        'Choose **Sign in with Autodesk** and use the Autodesk window, or choose **Use open Vault** and approve the request in Vault Client. Check the Vault, server and username in the header. The offer requires the same account and location.',
      ],
      [
        'Repeat only the lookup you need',
        'Choose **Repeat file search** or **Repeat item search**. Companion rechecks access and requests fresh results. Choose **Dismiss** to discard the offer. If no offer appears, select **Files** or **Items** and enter the search again.',
      ],
      [
        'Verify the returned record',
        'Check the folder for same-name files or the number for an Item. Reopen the intended version. When you finish, choose **Disconnect** to clear the session and search.',
      ],
    ],
    outcome:
      'You can resume an interrupted lookup without relying on rows from the old session. Changing accounts or deliberately disconnecting clears the offer.',
    related: ['vault-task-match-file', 'vault-access', 'vault-files'],
  },
] as const satisfies readonly (Guide & { id: keyof typeof vaultTasksCaptions })[];
