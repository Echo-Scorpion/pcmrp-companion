import type { Chapter } from './handbook';

export const workflows: Chapter[] = [
  {
    goal: 'quality',
    id: 'office-folder',
    lesson: 'overview-documents',
    title: 'Link a SharePoint folder and open the right file in Office',
    summary: 'Look inside a team file, then decide whether to edit the original.',
    example:
      'The team has a Word instruction and an Excel checklist for the same welding fixture. You need the row for part 001510 before asking Engineering about the drawing.',
    words: ['Permission', 'Revision', 'Pin'],
    terms:
      'SharePoint OneDrive Microsoft Word PowerPoint Excel sync online cloud link folder subfolders nested cache company files spreadsheet sheet preview editor',
    steps: [
      [
        'Find your team folder',
        'Check File Explorer for the library under your company name. If it is missing, open the library in SharePoint and choose **Sync**. Sign in through Microsoft if asked. Wait for the folder to appear.',
      ],
      [
        'Link only the folder you need',
        'Choose **Engineering → Documents → SharePoint → Link a folder**. Pick the team folder in Windows. A link is a shortcut for your sign-in on this computer. It leaves your teammates’ permissions alone.',
      ],
      [
        'Find the checklist',
        'Open **Fixtures**. Enter **weld & Excel** in **Search this folder**. A single click on **Weld checklist.xlsx** shows its saved values. Change **Worksheet** and look for **001510**. A cloud file can require **Load preview** first.',
      ],
      [
        'Check the folder when names repeat',
        'If the checklist is missing, choose **Search subfolders**. You might see two copies, one in **Fixtures** and one in **Fixtures / Press 2**. Compare the folder under each result. Select the one in **Fixtures** for this job. Use **Show folder** to see its neighbors.',
      ],
      [
        'Decide whether to edit',
        'If you only need the part number, stop here. **Open in Excel** or a double-click opens the real original. Word and PowerPoint files have their own Open buttons. Even in Practice, editing a linked file can change the team’s copy.',
      ],
      [
        'Check for changes',
        'After an authorized edit, save in Office and wait for OneDrive to sync. Choose **Refresh** in Companion. For a drawing issued to a job, check **Controlled documents** and the job revision separately.',
      ],
    ],
    outcome:
      'You found the right worksheet and kept the part number’s leading zeros. The job still points to the drawing that was approved for it.',
    fix: [
      'The file changed while I was looking at it',
      'Refresh and check the folder and name again. If access changes, stop using the files and check with the folder owner. **Remove link** removes the shortcut. OneDrive can still keep a local copy on the PC.',
    ],
    see: ['course-linked-library', 'course-documents', 'upload-document', 'use-documents'],
  },
  {
    goal: 'design',
    id: 'bom-levels',
    lesson: 'course-bom-excel',
    title: 'Export a BOM through level 2 or follow every branch',
    summary: 'Choose the depth, build date, quantity, paths and columns in an Excel file.',
    example:
      'Four carts need eight axle kits and four spare wheels. A buyer needs to check why the total includes 60 bolts. The bolts on the spares sit one level higher than those on the axles.',
    words: ['BOM', 'Exploded BOM', 'Usage per parent', 'Extended', 'Occurrence'],
    terms:
      'Excel spreadsheet export multiple levels BOM tree depth level 2 nested children part totals columns limit rows first tier subassembly branch editable workbook',
    steps: [
      [
        'Open the parent part',
        'In **Engineering → BOM Editor**, open the cart. Check its revision and any unsaved edits. **Export Excel** saves the open level. For a different depth, use **Preview** beside it.',
      ],
      [
        'Pick the depth you need',
        'Set **Build quantity** to **4**. **First level** shows the parts directly on the cart. Choose **Through level** and set **Last level** to **2** to add the parts inside those assemblies. The spare’s bolts appear here.',
      ],
      [
        'Count the deeper bolts',
        'Switch to **All levels**. Path **1.1.1** follows axle, wheel and bolt. That gives 8 kits × 2 wheels × 3 bolts = 48. Path **2.1** follows spare wheel and bolt. That gives 4 spares × 3 bolts = 12. Keep both rows.',
      ],
      [
        'Select a date and just the rows you need',
        'For a dated build, check **Only include lines active on a date** and set **Active on**. To narrow the sheet, set **Rows** to **Pick rows** and **Show** to **One branch**. Review the picks for paths 1 and 2 together.',
      ],
      [
        'Check your totals',
        'Keep path, part number, extended quantity and unit. Choose **Add totals by part and unit** and **Preview part totals**. The example should show **60 EA** for bolts. Choose **Save workbook**. In Excel, check the scope on **Assembly** and the paths on **BOM tree**.',
      ],
    ],
    outcome:
      'The workbook explains the 48 + 12 split. You can edit the saved copy in Excel. Changing a quantity there won’t recalculate totals or change the BOM or cart order in Companion.',
    fix: [
      'I get 12 instead of 60',
      'At level 2 the wheel on the axle still hides its bolts. Use **All levels** and check that your picks include both bolt rows. Resolve any warnings about missing or looping branches before relying on a total.',
    ],
    see: ['excel-preview', 'edit-bom'],
  },
  {
    goal: 'floor',
    id: 'station-photo',
    lesson: 'overview-procedures',
    title: 'Scan a station QR code from a photo',
    summary:
      'Check the printed code against the job. If a visitor PDF closes, find the approved steps.',
    example:
      'The station has SOP/INS-10. The cover of a related job has REV/INS-10/3. They can show different copies even when the part number matches.',
    words: ['QR code', 'SOP', 'Revision'],
    terms:
      'QR camera reader phone photo keyboard USB barcode scanner printed label SOP station task folder exact pinned reference look up visitor link posted guide live PDF download offline expired revoked',
    steps: [
      [
        'Pick your input',
        'In **Engineering → Procedures**, choose **Scan code**. Use **Choose photo** for a PNG or JPEG, or **Start camera** to show the square. Keep the whole border in view. You can also type the printed code in the field.',
      ],
      [
        'Check the preview',
        'Read the code next to the preview. If a letter or number differs, choose **Scan again**. If it matches, choose **Use code**. This fills the field. Choose **Open procedure** to look up the record.',
      ],
      [
        'Read the revision',
        'A station label beginning **SOP/** opens the current approval. A **REV/** label opens the exact copy on the cover for reference. Look for the part, station and revision on your job before recording work.',
      ],
      [
        'Get help with a mismatch',
        'If the job has a different revision, stop and ask your supervisor to check the job link. A newer station copy does not automatically replace the one on a released job.',
      ],
      [
        'If a visitor PDF closes',
        'On a visitor PDF, choose **Step by step** to read on screen. If printing stops, the next check closes the PDF and tries to reopen the same revision in your selected language. **Live PDF** disappears. Check the revision and find your step again. Record job checks in Companion.',
      ],
      [
        'Reopen a posted guide',
        'If you are offline, reconnect to the company network. Choose **Try again** and enter the **Visitor password** if asked. If the approval changed, compare the new revision and language with the job. Stop on a mismatch. For an expired or revoked link, ask your supervisor for a current visitor code.',
      ],
    ],
    outcome:
      'You can identify the revision in front of you. A scan by itself records no checks and changes no stock.',
    fix: [
      'Windows will not use the camera',
      'Cancel the scanner and type the printed text or use a keyboard-style scanner. Check your page. A bin label belongs in Kanban and a training slip belongs in Skills.',
    ],
    see: ['use-procedures', 'use-kanban', 'use-skills'],
  },
  {
    goal: 'quality',
    id: 'instruction-batch',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Move approved instructions together or save a ZIP',
    summary: 'Check a set of approved instructions before proposing the same change to each.',
    example:
      'You want three welding instructions in one folder. Two are ready to move and the third already has a newer draft. You still need a reference copy of the older approvals.',
    words: ['SOP', 'Revision', 'Draft', 'Hold'],
    terms:
      'batch revision ZIP archive folders station approved move group export backup Word attachments mass edit select shift tags',
    steps: [
      [
        'Narrow the list',
        'Choose **Procedures → Browse folders**. Select the folder, station and tag first. Enter words with **&** if both must match. A folder includes the folders inside it.',
      ],
      [
        'Choose a set',
        'Check the first row, then hold **Shift** and click the last checkbox. Read the selected count. A new filter clears the selection. **Select all shown** includes matching rows below the visible area.',
      ],
      [
        'Save reference copies if needed',
        'Use **Export ZIP**. Choose a new name and wait for the saved message. The ZIP holds the selected approved revisions, their attachments and Word copies in the available languages. Check approvals and holds in Companion before use.',
      ],
      [
        'Propose one change',
        'Choose **Revise selected** or drag the rows onto a folder. Enter the new folder, tags or review date. Choose **Preview changes**. Compare before and after for each row. Open any newer draft separately.',
      ],
      [
        'Send only the ready revisions',
        'Describe the reason. In this example the button says **Send 2 for review**. Read the outcome for each instruction. A procedure changes at the station only after the new revision is approved.',
      ],
    ],
    outcome:
      'The reviewers can check the proposed moves. The third draft stays intact. The saved ZIP remains a reference to the earlier releases.',
    fix: [
      'The export stopped while I chose a folder',
      'A revision or hold may have changed. Refresh, compare the new status, then select the approved records again. Choose a new ZIP name to protect earlier files.',
    ],
    see: ['overview-procedures', 'course-procedure-training'],
  },
  {
    goal: 'quality',
    id: 'instruction-files',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Turn a Word file or PDF into SOP steps',
    summary:
      'Bring in the useful parts of an existing instruction and check them against the original.',
    example:
      'A two-page Word document shows how to identify a bag. It includes a title, a warning and a table. The operator needs one action with a clear way to tell if the bag is right.',
    words: ['SOP', 'Draft', 'Revision'],
    terms:
      'import Word DOCX PDF text file old manual page scan procedure steps instructions mapping table',
    steps: [
      [
        'Start a draft',
        'Open **Procedures** and search for the task first. Choose **Create revision** on an existing procedure or **New procedure** for a different task. Use **Import files** for a Word .docx, PDF or plain .txt file.',
      ],
      [
        'Compare the original',
        'Pick a paragraph, page or line. Read the source beside it. Check any table headings, warnings and units in the original file. A diagram or a scanned page may have no text to copy.',
      ],
      [
        'Write one clear check',
        'For the example, enter **Match the bag** in **Step title**, “Find the four digits on the label” in **Instruction**, and “The label reads 0412” in **Expected result**. Keep the leading zero. Copy any stop rule into the warning.',
      ],
      [
        'Check what will be added',
        'Use **Review** and compare each proposed step with the source. Use **Edit step** to fix a mismatch. Confirm only after you have read the original. Choose **Add 1 step to draft** for the single example.',
      ],
      [
        'Check the whole procedure',
        'Add any necessary diagrams and descriptions to their steps. Check their order. Enter **What changed?** and choose **Save draft** when the instruction is complete. Approval is separate.',
      ],
    ],
    outcome:
      'The imported instruction is editable. The original Word or PDF file stays unchanged. An earlier approval remains in place during review.',
    fix: [
      'The preview is blank or a table reads out of order',
      'Read the original and type the correct action, warning and expected result. A page image can contain words the text reader cannot see. Keep the step out of review until a person checks it.',
    ],
    see: ['course-procedure-training', 'overview-procedures', 'overview-documents'],
  },
  {
    goal: 'quality',
    id: 'instruction-markup',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Mark a photo with an arrow or choose a video frame',
    summary:
      'Show the exact place to look on a fixture. Check the picture at the size an operator will see it.',
    example:
      'Both sides of a clip look alike. A blue line on the fixture shows which way it must face. Your picture needs to show the line without hiding it.',
    words: ['SOP', 'Draft'],
    terms:
      'arrow annotate screenshot crop redact step camera record screen clip still frame trim silent video picture markup good bad example',
    steps: [
      [
        'Start from the right step',
        'Open the draft and choose **Edit photo or video** on that step. Pick an authorized picture. **Record screen** and **Record camera** make silent recordings. Keep names and private files out of view.',
      ],
      [
        'Show the part clearly',
        'Use **Crop** to remove the empty bench around the clip. Select **Arrow** and drag from the empty space toward the blue line. The arrowhead should end beside the line. Choose **Undo** if it covers the mark.',
      ],
      [
        'Pick a still or clip',
        'For a picture, choose **Attach image**. For a video, pause on a clear view and use **Attach frame** for a printable example. To show motion, choose a start and end less than a minute apart and use **Attach silent clip**.',
      ],
      [
        'Write what to check',
        'Add the image description “Blue line faces the operator.” Check the step in the draft and review the print view. A paper copy needs enough words to explain the check without video.',
      ],
    ],
    outcome:
      'The draft contains a visual example and a written check. A reviewer can verify both before releasing the revision.',
    fix: [
      'I cannot tell which part the arrow points to',
      'Go back to the picture, crop it closer and place the arrow again. Check **Actual size**. For a moving part choose a second still showing the correct final position.',
    ],
    see: ['overview-procedures', 'course-procedure-training'],
  },
  {
    goal: 'quality',
    id: 'instruction-language',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Reuse an approved Spanish translation in a draft',
    summary: 'Copy a checked phrase once and review it in the new context.',
    example:
      'Two steps use the same English sentence about a clip label. The second step has a different measurement. Only the unchanged sentence is a candidate for reuse.',
    words: ['SOP', 'Draft', 'Revision'],
    terms:
      'translation language English Spanish Español French es bilingual multilingual warning existing approved exact words blanks',
    steps: [
      [
        'Check the source first',
        'Read the full source instruction, result and stop rule. Choose **Add language**. Type **Spanish** or **Español** in **Translation language** and pick Spanish. The code is **es**.',
      ],
      [
        'Find the earlier wording',
        'Choose **Reuse approved translations** and open the approved instruction with the same sentence. Compare each proposed pair. Only exact source matches with empty translation fields qualify.',
      ],
      [
        'Choose just the matching sentence',
        'Check the instruction about reading the clip label. Leave anything uncertain unchecked. Use **Add selected text to draft**. Compare the number, unit and warning in the new step.',
      ],
      [
        'Finish and review',
        'Use **Next blank** or **Ctrl + Enter** to move through the missing text. Check any marked differences. Have a fluent reviewer verify the complete translation and all limits before approving it.',
      ],
    ],
    outcome:
      'Previously entered words remain in place. The new translation stays with its source revision and follows the same approval.',
    fix: [
      'The suggestion I expected is missing',
      'Check both language codes and the exact source wording. A different limit or a filled-in translation can remove the match. Type the translation and have a person check it.',
    ],
    see: ['course-procedure-training', 'use-procedures'],
  },
  {
    goal: 'floor',
    id: 'missed-station-check',
    lesson: 'course-checks',
    supervisor: true,
    title: 'Find a missed red card check and follow its recheck',
    summary: 'Use the times and both attempts to explain a late check, a failure and a later pass.',
    example:
      'The 9 a.m. packing cart check has no result at 9:07. A worker then finds three trays where four are required. The fourth tray arrives later.',
    words: ['Kamishibai', 'Hold', 'SOP', 'Revision'],
    terms:
      'recurring task missed failed red green audit card late deadline station Kamishibai evidence correction recheck checklist',
    steps: [
      [
        'Check the deadline',
        'Open **Procedures → Track tasks**. Choose **Refresh** and **Missed**. Check the date, station and name. At 9:07 the missing result makes the check late. A failed measurement is a different event.',
      ],
      [
        'Keep the actual finding',
        'The worker opens the right occurrence, records **3** and explains which slot is empty. They follow the stop rule. The supervisor chooses **Failed → Review hold** and reads that first result.',
      ],
      [
        'Resolve the cause',
        'Verify that the missing tray is in place. Record what was checked. Resolving a hold allows a recheck. It cannot supply a passing answer for the worker.',
      ],
      [
        'Check again',
        'The worker chooses **Check again → Start recheck**, checks every step again and records the actual count of **4**. In **View evidence**, verify the first result, correction, later pass and names.',
      ],
    ],
    outcome:
      'One date can appear under Missed, Failed and Completed because all three events happened. Count the scheduled date once.',
    fix: [
      'Tomorrow’s task shows up instead',
      'Check whether the printed code ends with a date. A series code covers several dates. Choose the original date before opening its evidence.',
    ],
    see: ['use-procedures', 'course-procedure-training'],
  },
  {
    goal: 'quality',
    id: 'skills-group',
    lesson: 'course-training',
    supervisor: true,
    title: 'Assign a group training quiz and verify shift coverage',
    summary: 'Compare a training target with what a person can demonstrate today.',
    example:
      'Kitting needs two people who can match labels without help. Nia can work alone. Ari can do the job with help. Both have met their earlier targets.',
    words: ['Assessment', 'Target level', 'Work center'],
    terms:
      'skills station matrix headcount shift supervisor coach group training quiz course qualified level sign off renewal allow one more try unlock quiz grant retry',
    steps: [
      [
        'Check the gap',
        'Open **Skills → Coverage & history → By station & shift**. For this example, Kitting needs two people at level 3 on the day shift. Ari is level 2. Only Nia counts toward that minimum.',
      ],
      [
        'Pick the course',
        'In **Courses**, choose the correct edition of the label-matching course. Check the level, questions, renewal rule and trainer check. Select **Assign course**. Set a session and due date. Leave **Set targets only** off to deliver the quiz.',
      ],
      [
        'Confirm the group',
        'Use the station and shift filters. Check the names and IDs. Choose **Preview assignment** to see who will receive it and whose target will change. Confirm the count before assigning. Give each person their own slip.',
      ],
      [
        'Help someone who has no attempts left',
        'In **Skills → Assignments**, choose **Needs coaching**. Match the person and course, then choose **Check work**. Review the missed question together. Write what to repeat in **What you saw or what to practice**. Sign under **Supervisor signature**, check the name in the confirmation box and choose **Allow one more try**. Look for **Saved** and the right name. The learner must still answer again.',
      ],
      [
        'Verify the result',
        'Use **Assignments** to see who needs coaching or a supervisor’s check. Watch the person do the task. Record only what you verified. Check the date and headcount again under **Coverage & history**.',
      ],
    ],
    outcome:
      'Ari counts toward the minimum once the assessment shows current independent work. An assignment or pending signature alone cannot fill the gap.',
    fix: [
      'Everyone has a target but we are still short',
      'Check the required level and expiry dates. Two rows for the same person count as one person. Check whether a new revision requires a fresh assessment.',
    ],
    see: ['use-skills', 'overview-skills'],
  },
  {
    goal: 'floor',
    id: 'skills-slip',
    lesson: 'course-learner',
    title: 'Open a training slip and sign your own work',
    summary: 'Find your assignment, take the quiz and check what still needs a trainer.',
    example:
      'Ari has a slip for a two-part course at the kit table. The card reads 0412. Two bags are labeled 0412 and 0421.',
    words: ['QR code', 'Assessment', 'Pending'],
    terms:
      'sign my training slip QR personal assignment start course quiz help answers score retry coaching no attempts left quiz locked lost training slip missed question view result',
    steps: [
      [
        'Check your name',
        'Sign in as yourself. Check the name on the slip before opening **Skills → My training**. Give someone else’s slip back to the trainer. Match the course, station and due date to your assignment.',
      ],
      [
        'Open the assignment',
        'Typing? Enter the code in **Scan or type a training code**. Check all 12 characters after TR/, including any leading zeros, then choose **Open slip**. Using a camera or photo? Choose **Scan code**, check the preview and choose **Use code**, then **Open slip**. Lost the slip? Choose **Start course** for a new assignment or **Continue course** to resume your work.',
      ],
      [
        'Finish the first item',
        'Follow **Prepare the tray**. Type your own name under **Your signature**, check the statement when it is true and choose **Complete self-check**. Look for **1 of 2 items complete**.',
      ],
      [
        'Compare the labels',
        'Read every digit, including the first zero. The card matches 0412. The last two digits in 0421 are reversed. Answer both questions, sign, check the statement and choose **Submit quiz**.',
      ],
      [
        'Check the next step',
        '**No attempts left** or **Needs coaching**? In **My training**, choose **View result** if shown. Go over the missed question with your trainer. Reopening the slip cannot add an attempt. Once your trainer allows a retry, choose **Refresh**, then **Continue course**. Read the trainer note and answer again. Even with a perfect score, **Trainer check** means you still need to show your work to the trainer. If **Continue course** names another activity, you can start it while you wait.',
      ],
      [
        'Check what counted',
        'After the trainer signs off, check **My targets and renewals** for your level and dates. If your skill expires today, ask your supervisor for a renewal today. Under **Past courses**, choose **View record** to see what was saved.',
      ],
    ],
    outcome:
      'Your answer is saved against your assignment. You can see whether anything remains before the skill is signed off.',
    fix: [
      'Open slip cannot find my course',
      'Check your sign-in and the code on the slip. Return to **My training** and look for the assignment. Ask the trainer to check the person linked to the slip if it is still missing.',
    ],
    see: ['learn-help'],
  },
  {
    goal: 'quality',
    id: 'station-board',
    lesson: 'setup-skills',
    supervisor: true,
    title: 'Show a shift’s staffing gap without showing employee scores',
    summary: 'Put the count for the right station on a shared display.',
    example:
      'A shift leader needs to show that Kitting still needs one independent checker. Individual test answers should stay off the shared screen.',
    words: ['Work center', 'Target level', 'Assessment'],
    terms:
      'station display screen TV wallboard live coverage staffing team shift privacy anonymous skill gaps',
    steps: [
      [
        'Open the board privately',
        'In **Skills → Matrix**, choose **Station display**. Choose your station and shift and use **Apply filters**. Check the labels before showing the screen to the team.',
      ],
      [
        'Compare the counts',
        'Read how many people meet the required level and how many the station needs. Look at the time of the last successful check. Use **Refresh** if the count looks old.',
      ],
      [
        'Keep the detail private',
        'Use **Print or save PDF** for a dated snapshot. Turn off sharing before you leave the display or return to the matrix. Open individual training evidence privately.',
      ],
    ],
    outcome: 'The team sees where help is needed without seeing individual scores or answers.',
    fix: [
      'The count changed after printing',
      'A saved or printed page shows one moment. Check the date, filters and latest live count before assigning the next job.',
    ],
    see: ['course-training', 'use-skills'],
  },
  {
    goal: 'quality',
    id: 'kanban-set',
    lesson: 'setup-kanban',
    supervisor: true,
    title: 'Update several bin cards and replace the old labels',
    summary: 'Review the changed values together and keep the right label at each bin.',
    example:
      'Two bins in Bay 4 moved to the other end of the aisle. The same clips are still needed. A third bin on a different shelf should stay where it is.',
    words: ['Kanban', 'Trigger', 'Version'],
    terms: 'kanban import batch edit cards replace printed queue compare bin label current',
    steps: [
      [
        'Identify the cards',
        'Open **Kanban**. Search for the part and destination. Check the card ID and version for each bin. For an existing set, select the current rows. **Import cards** is for new cards.',
      ],
      [
        'Review the difference',
        'Use **Edit selected**. Compare old and new values. Confirm that the part, stock unit, trigger and refill quantity still match the bin. Stop if a selected card or version is wrong.',
      ],
      [
        'Check the active versions',
        'Follow the review shown for your team. Before replacing any labels, verify the active version of each card. Choose **Add to print queue** and check the labels against the physical bins.',
      ],
      [
        'Replace the labels',
        'Use the print preview to check the size and QR destination. Match each printed label to its bin before removing the older one. Confirm placement only after the right labels are in place.',
      ],
    ],
    outcome:
      'Each affected bin has its active label. The other shelf is unchanged. Editing a label creates no refill by itself.',
    fix: [
      'The old version still appears',
      'Look for a pending review. Refresh and compare versions before printing again. If a new request is already open, check its status before requesting more stock.',
    ],
    see: ['use-kanban', 'course-kanban'],
  },
];
