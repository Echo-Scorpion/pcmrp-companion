import { prepareCourse } from './course';

export const documentCourse = prepareCourse({
  id: 'course-documents',
  page: 'documents',
  title: 'Check a SharePoint file and pin the right sheet to WO-16',
  summary:
    'Prepare the weld station for serial 24. Compare two bracket drawings, find a fixture in a shared workbook and give the new job its own approved plate drawing.',
  terms:
    'full course worked example synced folder OneDrive File Explorer working file preview Excel welding fixture PL-001 DW-15 DW-26 WO-16 original',
  needs: ['supervise:documents'],
  chapters: [
    {
      title: 'Find the drawing on the earlier job',
      detail:
        'Open **Engineering** → **Documents**. In **Controlled documents**, search the **Library** for **FAB-001**. The bracket drawing DW-15 shows **Rev B** and **Approved**. Now choose **Pinned to work**. The earlier job WO-15, serial 23, still has Rev A. A pin keeps the exact revision a job received. Ask a supervisor to review the warning before using an older sheet.',
      cues: [
        'The weld station needs a plate drawing for WO-16, serial 24. Open Documents under Engineering.',
        'Start in Controlled documents. This is where we check which copies the team approved.',
        'Library shows the latest revision of each document. A revision is a version with its own label.',
        'Enter FAB-001, the part on the work order. We will check what the last job used first.',
        'Choose Search. A single part can have several drawings, so read each title.',
        'DW-15 is the bracket drawing. Rev B means the sheet carries revision label B.',
        'Approved means B is available for new work. Did the earlier job receive B too?',
        'Choose Pinned to work. A pin keeps a specific version attached to the work that received it.',
        'Check the job and serial. WO-15, serial 23, is the earlier job at operation 20 WELD.',
        'Rev B supersedes A. That means B replaced A for new work. This job still has A. Ask a supervisor before using it.',
      ],
    },
    {
      title: 'See what changed between A and B',
      detail:
        'On the old pin choose **Compare revisions**. Compare A with B and read **Reason for approval**. Choose **Compare originals**. Both sheets have three holes and a small notch on the left. B adds an arrow pointing to that notch. Close the comparison. The old pin stays on A. Never use a withdrawn copy for new work.',
      cues: [
        'Choose Compare revisions. Let us see exactly what the supervisor needs to check.',
        'Compare A with B. If there are several choices, match the revision labels before reading the differences.',
        'Pinned to this work marks the sheet WO-15 received. A stays on file as evidence.',
        'Latest revision marks B. Check Approved as well. Even the newest can be withdrawn.',
        'Read Reason for approval. Engineering wanted the small notch on the left to be easy to find.',
        'Choose Compare originals to see the two drawings side by side.',
        'Look at A. Find the three round holes and the little cutout on the left edge.',
        'Now look at B. The arrow points to that same cutout. It helps explain the change.',
        'Close the comparison. Looking at the two sheets leaves the earlier job alone.',
      ],
    },
    {
      title: 'Link the team folder on this computer',
      detail:
        'Choose **SharePoint** to look up the weld fixture. Use a team folder that already appears in File Explorer. If it is missing, expand **My folder isn’t in File Explorer** for the OneDrive steps. Choose **Link a folder** and select the synced folder. Here that is **Production engineering**. Search looks in the open folder. Clear the search and enter **Fixtures** if you start one level too high.',
      cues: [
        'Next find the fixture that holds the plate. Choose SharePoint for the team’s working files.',
        'Use a folder you can already see in File Explorer. Our example uses practice files.',
        'If the folder is missing, expand the File Explorer help here.',
        'Open the team library in SharePoint and choose Sync. Wait for OneDrive to show the folder in File Explorer.',
        'The link is yours on this computer. It gives nobody else permission and approves no documents.',
        'Choose Link a folder and select the synced folder on this computer. Our example supplies the folder for us.',
        'Check Production engineering under Training company. A folder with the same name could belong to another team.',
        'Try weld in Search this folder. We need the fixture log.',
        'No matches in this folder. Search looks here, so the workbook could still be one folder down.',
        'Choose Clear filters to bring the folder names back.',
        'Enter Fixtures. Check the folder path above the list whenever a search comes up empty.',
      ],
    },
    {
      title: 'Find PL-001 without editing the workbook',
      detail:
        'In **Fixtures**, search for **weld & Excel**. Select **Weld checklist.xlsx** once. In **Fixture log**, PL-001 is at Station 4. Switch **Worksheet** to **Replacements** to see the part and count. A preview shows saved values. **Open in Excel** can open the team’s actual file. The practice warning offers **Cancel**. In live use the original can open immediately, so stay in the preview to read.',
      cues: [
        'Try weld again inside Fixtures. This time look at the file names.',
        'Two of the four items match. One is a workbook and the other is a Word document.',
        'Enter weld & Excel. The ampersand asks for both clues, so the Word file drops out.',
        'Select Weld checklist.xlsx once to read the saved values here. Avoid double-clicking.',
        'Find PL-001. Follow that row across to Station 4. Its last check is listed as December 10.',
        'PL-002 belongs to Station 5. A nearby row can be right for a different fixture.',
        'Change Worksheet to Replacements. This lets you read another sheet without launching Excel.',
        'Read part 001510 and quantity 3. Keep the leading zeros if you copy that part number.',
        'The preview shows text and saved values. A chart or picture may be missing.',
        'Read the practice warning. A linked team file is still real, even when Companion is in practice.',
        'Here we can see a practice warning by choosing Open in Excel. In live use this can open the file immediately.',
        'Read the file name. Saving changes in Excel could share them with the team through OneDrive.',
        'Choose Cancel. We only needed to look up Station 4, so the original stays closed.',
        'Close preview to get back to the file list.',
      ],
    },
    {
      title: 'Recover when a file changes',
      detail:
        'Clear the search. In this example **Dated tooling list.xlsx** changed after the folder loaded. Choose **Refresh** before selecting a file again. **Weld jig instructions.docx** is online only. **Load preview** can download a copy through OneDrive. A working note can change at any time. Return to **Controlled documents** for the approved job sheet.',
      cues: [
        'Clear the search so we can check the other files in Fixtures.',
        'Select Dated tooling list.xlsx. What happens if a coworker has changed it since we opened the folder?',
        'The preview stops. The file you picked may have changed. Do not rely on the earlier copy.',
        'Choose Refresh and reselect the file you need. If the warning repeats, check with its owner.',
        'Now select Weld jig instructions.docx. The cloud beside the name means it is online only.',
        'OneDrive may need to download this file. Check your connection and permission first.',
        'Choose Load preview when you need the text. The video uses a sample stored in memory.',
        'We can read a note about the plate. Its presence in this folder tells us nothing about approval.',
        'Select Original.xlsm. The ending means this workbook can contain macros.',
        'Companion does not open macros. Ask the owner for a supported copy if you need to read it.',
        'Return to Controlled documents. We still need an approved plate drawing for WO-16.',
      ],
    },
    {
      title: 'Prepare the four-hole plate drawing',
      detail:
        'Engineering supplied a separate drawing, **DW-26-A.pdf**, for the plate on FAB-001. Search **Library** for **DW-26** before creating it. If the number already exists, use **New revision** on its latest entry. Here a Documents supervisor chooses **New document**, checks revision **A**, enters **Four-hole mounting plate**, selects **Engineering** and chooses the authorized PDF. Add instructions, limit it to FAB-001 and explain the approval.',
      cues: [
        'Choose Library. The bracket and the plate have separate drawings, even though both apply to FAB-001.',
        'Enter DW-26, the number on the plate drawing supplied by Engineering.',
        'Choose Search before adding anything. If DW-26 already exists, open its latest entry and use New revision.',
        'No matching records. Check the filters and confirm with Engineering that this is a new number.',
        'A Documents supervisor with permission to keep the file chooses New document.',
        'Enter DW-26. Keep this document number when the plate drawing changes later.',
        'Check revision label A against the sheet. Use the actual label even when Companion suggests one.',
        'Enter Four-hole mounting plate. A clear title helps someone choose between the plate and the bracket.',
        'What if the original came from SharePoint? Select that source to see what you would need.',
        'You need the internal item ID and exact file version. Leave out web links, file paths and passwords.',
        'Our authorized PDF came directly from Engineering. Switch Source back to Engineering.',
        'Choose DW-26-A.pdf under Approved file. Only choose an original you have permission to keep here.',
        'Add a short instruction explaining how to recognize the correct plate.',
        'Expand Limit this document to specific work. A value here must match each job that uses the sheet.',
        'Enter FAB-001. Leave the job blank for now so this drawing can apply to other jobs for the same part.',
        'Explain why this sheet is ready. The supervisor needs to know which feature you checked.',
      ],
    },
    {
      title: 'Review the file before making it available',
      detail:
        'Choose **Review revision** to submit a private copy for checking. Match DW-26, revision A, FAB-001 and the original file. Count four holes. If anything differs, choose **Back to editing**. Only an authorized reviewer should check the confirmation and choose **Approve revision**. Verify **Approved** on DW-26, Rev A. Approval makes the sheet available. Pinning it to the job is a separate step.',
      cues: [
        'Choose Review revision. Companion sends a private copy for checking. Other jobs cannot use it yet.',
        'Read back DW-26, Rev A and Four-hole mounting plate. Check FAB-001 underneath.',
        'Count the holes from left to right. There are four. The bracket drawing earlier had only three.',
        'Check the reason against the original. Would another supervisor understand why this file was chosen?',
        'If the file or part is wrong, choose Back to editing. Stop if you lack approval authority.',
        'Everything matches our sample. The authorized supervisor checks the review confirmation.',
        'Choose Approve revision. This approval takes effect now.',
        'Look for Approved on DW-26, Rev A. We still need to tell Companion which job gets the sheet.',
      ],
    },
    {
      title: 'Pin the sheet to WO-16 and verify it',
      detail:
        'Choose **Pin revision**. Check the fixed part **FAB-001**. Enter job **WO-16**, serial **24** and operation **20 WELD** exactly as shown on the work order. Add a note and choose **Confirm pin** once. Search **Pinned to work** for WO-16. Verify the saved references and use **Preview original** to check the four holes again. The earlier job keeps its own drawing.',
      cues: [
        'Choose Pin revision to attach this approved copy to the work that needs it.',
        'FAB-001 is already fixed by the drawing. If the job has a different part, stop and check the drawing.',
        'Enter WO-16. WO-15 belongs to the earlier job.',
        'Enter serial 24. A serial tells you which unit this sheet goes with.',
        'Copy 20 WELD exactly from the work order. Keep the operation number and name together.',
        'Add a note for this job so the person at the station knows what to check.',
        'Check all four references and choose Confirm pin once. The job and its parts list stay unchanged.',
        'Look for Revision pinned to this work. If the reply is lost, check Pinned to work before trying again.',
        'Read back FAB-001, WO-16, serial 24 and 20 WELD on the saved record.',
        'Can the next shift find it? Enter WO-16 in Search records under Pinned to work.',
        'Choose Search. Check the serial as well if the same job appears more than once.',
        'The result is DW-26, revision A. Revision B on the bracket belongs to a different drawing.',
        'Choose Preview original from this pin to see exactly what the job received.',
        'Four holes. WO-16 has the approved plate sheet. The shared workbook stayed closed in Excel.',
      ],
    },
  ],
  practice:
    'Pause before confirming the pin. The fixture log puts PL-001 at Station 4. WO-15 has a three-hole bracket drawing. Which document, revision, serial and operation does WO-16 need for the plate? Find the answers on screen without opening the workbook in Excel.',
  check:
    'WO-16 needs DW-26, Rev A, for FAB-001, serial 24, operation 20 WELD. Open the pinned original and count four holes. The fixture log tells you where to find PL-001. It cannot tell you which drawing was approved.',
  outcome:
    'WO-16 opens the four-hole plate drawing from its own pin. WO-15 keeps its earlier bracket drawing, and the team’s working files stay unchanged.',
  warning:
    'Only approve files you have permission to retain and release. A linked SharePoint file can be real in practice mode. Use a single click for a preview. Saving the original in a desktop app may share your changes.',
  tip: 'Press / to find a controlled record. In a linked folder use Ctrl+F. If a search comes up empty, check the source and folder before changing the words.',
  related: ['overview-documents', 'upload-document', 'use-documents'],
});
