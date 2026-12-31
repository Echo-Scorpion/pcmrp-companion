import type { Chapter } from './handbook';

export const shop: Chapter[] = [
  {
    goal: 'floor',
    lesson: 'use-dispatch',
    title: 'Run your assigned operation without counting twice',
    summary:
      'Start your own clock, record good pieces and pause for a break without stopping the crew.',
    example:
      'Your operation needs eight good pieces. You finish five before lunch and three after. There is no scrap in this example.',
    words: ['Operation', 'Work center', 'Work Order', 'Scrap'],
    terms: 'my jobs today punch in clock on start stop lunch break report time',
    steps: [
      [
        'Open the right work',
        'Choose **Production → My Work** and the WO number. Compare the operation number, station, revision, instructions and quantity with the work in front of you. Pause an earlier clock first.',
      ],
      [
        'Start your own clock',
        'Select the labor type and choose **Start operation**. Every person working with you starts their own clock.',
      ],
      [
        'Record five',
        'Enter **5** in **Good** and choose **Record quantities**. Check **Still needed**. It should show **3**. Explain any scrap separately.',
      ],
      [
        'Take a break',
        'Save new counts first. Enter the reason and choose **Pause my clock**. Use **Block operation** only when the whole crew must stop. Choose **Resume operation** when you return.',
      ],
      [
        'Finish the last three',
        'Check the saved five. If the other workers have paused, enter **3** in **Good** and choose **Finish operation**. If all eight were already recorded, leave the new counts at zero.',
      ],
    ],
    outcome:
      'The job shows eight good pieces. The next dependent operation can start. The final operation goes to a supervisor for approval.',
    fix: [
      'You typed eight after recording five',
      'Before saving, replace eight with the three new pieces. If it already saved, keep the job and operation numbers and ask the supervisor to review the recorded quantities.',
    ],
    see: ['overview-dispatch', 'review-dispatch'],
  },
  {
    goal: 'floor',
    lesson: 'release-dispatch',
    supervisor: true,
    title: 'Release two operations in the right order',
    summary:
      'As a supervisor, check the remaining demand, assignment and required sequence before giving work to the crew.',
    example:
      'An open line needs eight frames. Welding must finish before the final inspection. The printed packet is ready.',
    words: ['Release', 'Routing', 'Operation', 'Work center'],
    steps: [
      [
        'Check the demand',
        'In **My Work → New release**, choose the open sales line. Verify the eight still required. Compare any previous releases and shipments before planning more work.',
      ],
      [
        'Check the design',
        'Enter **Build date for BOM**, verify **Required date** and choose **Review BOM**. Compare the revision, units and components with the job. Stop if the design is unclear.',
      ],
      [
        'Set the sequence',
        'Name the first operation Weld and select its work center and eligible employees. Use **Add operation** for Inspect. Under **Must finish first** for Inspect, choose Weld. Include the instructions and check the crew.',
      ],
      [
        'Release once',
        'Check the quantity, date and order of the two operations. Choose **Release to workers** once. Keep the WO number. Use **All workers** to check the assignment if needed.',
      ],
    ],
    outcome:
      'The crew sees the released job with its chosen revision. Inspection waits for welding to finish.',
    fix: [
      'An employee is missing',
      'Check their account and My Work access. If a previous release or shipment is unclear, reconcile it before creating another job. Printing the packet alone cannot release it.',
    ],
    see: ['use-dispatch', 'review-dispatch'],
  },
  {
    goal: 'floor',
    lesson: 'use-picking',
    title: 'Pick three of five clips and return one',
    summary:
      'Follow one lot from the shelf to the job. Use the right return for staged and issued pieces.',
    example:
      'A released job needs five CLIP-010 clips. Stores has three in bin A-12, lot L-7. You stage all three, issue two and put back the staged spare.',
    words: ['Pick', 'Stage', 'WIP', 'Lot'],
    terms: 'picked too many partial pull gathered put back return stage issued movement journal',
    steps: [
      [
        'Match the job and bin',
        'In **Production → Pick Lists → Released jobs**, select the job and choose **Build pick sheet**. Select the correct line. Check CLIP-010, Stores, A-12, EA and lot L-7. A printed sheet alone records no movement.',
      ],
      [
        'Gather three',
        'Enter **3** and the lot. Use a **Unique ticket**, then **Record gather**. Keep the receipt number. The three are held. Free stock has already fallen by three.',
      ],
      [
        'Stage three at the job',
        'Under **Movement**, match the gather number and lot. For the three delivered to the station choose **Record stage**. Check the stage number.',
      ],
      [
        'Issue just two',
        'Match the stage and enter **2** for **Record issue to WIP**. Check **Movement journal**. You should see two in work and one still staged.',
      ],
      [
        'Put back the spare',
        'Return the spare to the original bin. Choose **Put back** against the stage. Enter **1** and the reason, then **Record put back**. Check the new entry and the balance.',
      ],
    ],
    outcome:
      'Two are in WIP, zero are staged and one is free again. The job still needs three clips. Two of those are short. These movements stay in Companion.',
    fix: [
      'The spare was already issued',
      'Match the issue itself in **Movement journal**. Use **Return from WIP** for only the unused amount. For a lost reply, **Refresh sheet** and check the journal before recording more.',
    ],
    see: ['return-picked-parts', 'paper-picking'],
  },
  {
    goal: 'floor',
    lesson: 'use-kanban',
    title: 'Ask for one bin refill and confirm it',
    summary:
      'Read the bin label, check for an open request and confirm only after the parts are back.',
    example:
      'BIN-25 holds CLIP-25 at Bay 4, bin B3. The card says to request 30 pieces when 10 remain. You count 10.',
    words: ['Kanban', 'Trigger', 'Stock unit'],
    terms: 'empty bin scan qr code repeated request close refill pull card',
    steps: [
      [
        'Read the bin',
        'In **Production → Kanban**, scan the code into **Scan code or enter card ID**, or type **BIN-25**. Choose **Open card**. Compare the ID, version, part, destination and bin.',
      ],
      [
        'Check for an open refill',
        'Read the status and **Recent refill activity**. If a request is open, follow its number. Scanning by itself creates no request. Wrong part? Give the number to a Kanban supervisor. Check with Stores or the buyer before cancelling. Cancelling a refill does not stop a move or order. The supervisor opens **Cancel this request**, enters a **Reason** and chooses **Cancel request**.',
      ],
      [
        'Ask once',
        'At the ten-piece trigger, choose **Request refill** for **30 EA**. Wait for **Requested** and the request number. Ten is the amount left. Thirty is the amount to request. A supervisor records a separate arrangement with **Mark reordered** for a manual purchase, **Mark work arranged** for Make or **Mark move arranged** for Move. Keep the request open until the parts arrive.',
      ],
      [
        'Check the physical bin',
        'Check the part, amount and bin. If you put away all 30 pieces, leave **Amount placed now** empty and choose **Confirm bin refilled**. Look for **Refilled** on the same request. For a short delivery, enter only what you placed and choose **Record placement**.',
      ],
    ],
    outcome:
      'One request covers this refill. Its history shows the request and confirmation. A new request waits for the next trigger.',
    fix: [
      'You scanned twice or the save reply disappeared',
      'Look for the first request number. Choose **Verify original save** if offered. For an obsolete version, ask for the current label before pulling again.',
    ],
    see: ['setup-kanban', 'overview-kanban'],
  },
  {
    goal: 'floor',
    lesson: 'setup-kanban',
    supervisor: true,
    title: 'Make a bin card or replace a torn label',
    summary:
      'Use one identity for the bin and its refill signal. Reprint the current label when only the paper is damaged.',
    example:
      'A supervisor is setting up BIN-25 at Bay 4. The bin holds CLIP-25. Stores moves 30 each when 10 remain.',
    words: ['Kanban', 'Trigger', 'Version'],
    steps: [
      [
        'Look before creating',
        'In **Kanban → Find cards**, search for the part and location. If this bin already has a card, open that ID and go to **Preview labels**.',
      ],
      [
        'Set up a new bin',
        'For a genuinely new signal, choose **New card**. Enter **BIN-25** and **CLIP-25**. Choose **Single bin**, destination **Bay 4**, bin **B3** and confirm EA.',
      ],
      [
        'Set the refill rule',
        'Enter **10** in **When this many remain** and **30** in **Replenish this many**. For a transfer choose **Move** and set **Source area** to Stores. Check **Pull card preview** before **Save card**.',
      ],
      [
        'Check the paper',
        'Choose **Preview labels**. Match ID, version, part, bin and quantities on the pull card and label. For just a torn bin label, choose **Bin labels**. Check the print layout before **Print or save PDF**.',
      ],
      [
        'Test the fitted copy',
        'Remove the obsolete copy. Scan the current one and compare the ID and version with the bin. Use **Confirm labels placed** if shown and the current set is in place.',
      ],
    ],
    outcome:
      'The pull card and bin label open the same refill signal. Replacing damaged paper keeps the card identity.',
    fix: [
      'The scan shows a different version',
      'Check the current card by ID. Compare both printed copies and replace the old set. Keep any open refill with its existing number.',
    ],
    see: ['use-kanban', 'overview-kanban'],
  },
  {
    goal: 'quality',
    lesson: 'use-procedures',
    title: 'Record a check that falls outside the limits',
    summary:
      'Match your work to the approved procedure. Keep the actual measurement and report the failure.',
    example: 'Step 2 of a practice inspection permits 12 to 14 mm. The reading is 14.2 mm.',
    words: ['SOP', 'Revision', 'Operation', 'Hold'],
    terms: 'procedure measurement failed inspection flag exception wrong reading',
    steps: [
      [
        'Open the instruction',
        'In **Engineering → Procedures**, scan the station code or enter the procedure ID. Choose **Open procedure**. Select the language and compare the approved revision with the job.',
      ],
      [
        'Identify the step',
        'Confirm the part, job, serial and operation number before entering results. Two operations can share a station name. Check the number as well as the name.',
      ],
      [
        'Keep the reading',
        'Follow the approved instruction. Enter **14.2** mm. It is 0.2 mm above the maximum. Under **Explain the failed check**, describe the result and the affected work.',
      ],
      [
        'Record the hold',
        'Confirm the revision after performing the work. Choose **Record checks and hold**. Stop and notify the station supervisor. The hold covers this procedure, job and operation.',
      ],
    ],
    outcome:
      'The activity log keeps the out-of-range reading and its original revision. A supervisor can investigate and record a resolution. Other systems may still show the work as open.',
    fix: [
      'The operation is wrong',
      'Stop and verify the paperwork first. Changing the job, operation or serial clears unsaved checks. For an already recorded result, give the reference to the supervisor.',
    ],
    see: ['overview-procedures', 'setup-procedures'],
  },
  {
    goal: 'quality',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Write and approve a picture instruction',
    summary:
      'Show the action, the expected result and a clear reason to stop. Check every language before approval.',
    example:
      'A Procedures supervisor is writing INS-25 for a practice fixture at Bay 4. The employee must line up two blue marks.',
    words: ['SOP', 'Draft', 'Revision'],
    terms: 'visual author write procedure photo step image instructions translation review publish',
    steps: [
      [
        'Find the instruction first',
        'In **Procedures**, search by ID and task. For a change, open the existing instruction and choose **Create revision**. For a new task use **New procedure**. Enter INS-25, a title, Bay 4 and the source language.',
      ],
      [
        'Write one action',
        'Give the step a short title. In **Instruction**, enter “Line up the two blue marks.” In **Expected result**, enter “The marks form one straight line.” Add the warning “Stop if a mark is missing.”',
      ],
      [
        'Show the result',
        'Choose a **Photo** that shows both marks. Describe the straight line in **Image description**. Under **Required check**, choose **Pass or fail**. Use **Add language** when a translation is needed. Check the warning in that language too.',
      ],
      [
        'Save for review',
        'Describe the change in **What changed?** and check the approval rules. Choose **Use required reviewers** if offered. When the new work requires another skill check, select **Reassess linked skills after approval**. Choose **Save draft** and give the reviewers the ID and revision.',
      ],
      [
        'Check the publication',
        'For an update, open **Review changes from approved revision** and use **Changes only** to locate edits. Each reviewer checks the full picture, action, result and warning in every language. After **Approve revision**, confirm the current ID and revision at the station.',
      ],
    ],
    outcome:
      'An employee opening the station instruction sees the approved revision. The employee still needs to perform and record the checks.',
    fix: [
      'The first signature did not publish it',
      'Check the number of required reviews. A second supervisor may need to sign. Use **Return for changes** if the photo or translation is wrong.',
    ],
    see: ['course-station-author', 'use-procedures', 'overview-procedures'],
  },
  {
    goal: 'quality',
    lesson: 'use-skills',
    supervisor: true,
    title: 'Set a skill target and verify the evidence',
    summary: 'Use the matrix to distinguish a training need from the result of an assessment.',
    example:
      'The morning shift needs an employee who can work independently at Bay 4. The target is level 3. The employee has only shown level 2 so far.',
    words: ['Target level', 'Assessment', 'Revision'],
    terms: 'skills matrix training gaps coverage qualified renewal expiry re-verify',
    steps: [
      [
        'Find the right cell',
        'With Skills supervision, open **Production → Skills**. Search for the employee and skill. Check station and shift before adding another target.',
      ],
      [
        'Set the need',
        'For a new requirement choose **Set target**. Verify employee ID, name, station, shift and skill ID. Use the established skill name. Enter **Target level** 3 and the target date. Choose **Save target**. A new target starts **Not assessed**.',
      ],
      [
        'Check the evidence',
        'Select the cell. Compare the last assessment and any revision requiring a new check. Observe the employee or check the evidence. Enter the actual **Assessed level**, **Evidence type**, assessment date and expiry if applicable.',
      ],
      [
        'Record the result',
        'Record what the employee demonstrated and any reference. Choose **Record assessment**. Level 2 leaves a gap against 3. After a new demonstration at level 3, record the new evidence and reopen the cell to check both entries.',
      ],
    ],
    outcome:
      'Current evidence meeting the target clears the gap. Reading a guide or marking it complete cannot qualify an employee.',
    fix: [
      'The cell still says Re-verify',
      'Check the instruction revision and its approval date. The assessment must cover that revision on or after the required approval. Keep the earlier evidence in history.',
    ],
    see: ['setup-skills', 'overview-skills'],
  },
  {
    goal: 'quality',
    lesson: 'upload-document',
    supervisor: true,
    title: 'Approve the right original in Documents',
    summary:
      'Give the drawing a number and revision. Check the actual file before retaining it for work.',
    example:
      'The original for DW-26 revision A is a drawing of a four-hole plate. A similar three-hole drawing is in the same folder.',
    words: ['Revision', 'Version', 'Pin'],
    terms:
      'documents library original file upload approval PDF image preview add several DOCX Word manuals SOP',
    steps: [
      [
        'Find the number',
        'In **Engineering → Documents**, search for DW-26. An authorized reviewer uses **New revision** on an existing record or **New document** for the first approval. For up to eight files, choose **Add several documents**. Set the type to **SOP** for each Word manual (DOCX).',
      ],
      [
        'Identify the file',
        'Enter **DW-26**, revision **A** and “Four-hole mounting plate”. Check **Drawing** and **Engineering**. Under **Approved file**, select the authorized original. Check the name and extension.',
      ],
      [
        'Inspect the preview',
        'Enter the reason and choose **Review revision**. Read the title block, number and revision. Count the four holes and compare the work restrictions. Use **Back to editing** if anything differs.',
      ],
      [
        'Verify the approval',
        'If authorized and the file matches, confirm the review and choose **Approve revision**. Find DW-26 again. Check Rev A, the title and **Approved**.',
      ],
    ],
    outcome:
      'The library retains the approved original and who approved it. Use a separate pin for the work that needs it. Earlier pins keep their own revisions.',
    fix: [
      'The preview shows three holes',
      'Return to editing and choose the correct original. If the file fails validation, ask for a clean export in a supported format. Never approve by filename alone.',
    ],
    see: ['use-documents', 'overview-documents'],
  },
  {
    goal: 'quality',
    lesson: 'use-documents',
    title: 'Attach the correct drawing to one job',
    summary:
      'Find a specific approval and check the link against the actual serial and numbered operation.',
    example:
      'Part FAB-001 needs drawing DW-15 revision B on job WO-16, serial 24, operation 20 WELD.',
    words: ['Pin', 'Revision', 'Serial number', 'Operation'],
    terms: 'pinned work instructions document evidence find approved link',
    steps: [
      [
        'Find the original',
        'In **Engineering → Documents**, search by part or document number. Check the title and approval for **DW-15**, revision **B**. Preview the original and check its scope.',
      ],
      [
        'Match the paperwork',
        'Compare FAB-001, WO-16, serial 24 and the full operation **20 WELD**. Two steps can have the same name. Use the number from the job.',
      ],
      [
        'Pin if authorized',
        'The person responsible for linking chooses **Pin revision**. Enter the job, serial, operation and any work instructions. Check all references before **Confirm pin**.',
      ],
      [
        'Read the saved link',
        'In **Pinned to work**, check the job, serial, operation and drawing revision. Compare it with the sheet at the station. If the part occurs twice, verify the exact position too.',
      ],
    ],
    outcome:
      'Opening this work points to revision B. Approving a later revision leaves this earlier work record intact.',
    fix: [
      'A newer file has the same title',
      'Compare the pinned revision with the job. If it was withdrawn or is unsuitable, ask the document owner for a decision before using a different file.',
    ],
    see: ['overview-documents', 'upload-document'],
  },
  {
    goal: 'quality',
    lesson: 'design-form',
    supervisor: true,
    title: 'Issue a measurement form to the right operation',
    summary:
      'Set limits, approve the form and check that the employee receives a blank copy for this job.',
    example:
      'For a practice plate, FI-26 revision A needs width from 49.90 to 50.10 mm and thickness from 2.90 to 3.10 mm.',
    words: ['Form issue', 'Revision', 'Operation'],
    terms: 'design form inspection limits required issue fields',
    steps: [
      [
        'Create the layout',
        'With approval access, open **Engineering → Dynamic Forms → Design form**. Enter FI-26, revision A and “Mounting plate inspection”. Leave work restrictions blank only for a reusable layout.',
      ],
      [
        'Set each limit',
        'Use **Measurement** for Plate width. Enter mm, minimum **49.90** and maximum **50.10**. Keep **Required** checked. Choose **Add field**. For Plate thickness enter mm and **2.90** to **3.10**. Require that field too.',
      ],
      [
        'Approve the layout',
        'Give the reason and choose **Review revision**. Compare each label, unit and limit with the inspection instructions. Confirm the review and **Approve revision** when authorized.',
      ],
      [
        'Issue a blank copy',
        'On FI-26 revision A choose **Issue form**. Enter job WO-26, serial 31 and **1 · Finish**. Verify the number and name of the operation before **Confirm issue**. Check both blank fields in **Issued forms**.',
      ],
    ],
    outcome:
      'This issue keeps its approved layout for the specified job. The inspector supplies the readings during the actual check.',
    fix: [
      'The limits are on the wrong row',
      'Use **Back to editing** before approval. If a copy was already issued, preserve the original evidence and ask the supervisor to check the correction path.',
    ],
    see: ['use-forms', 'overview-forms'],
  },
  {
    goal: 'quality',
    lesson: 'use-forms',
    title: 'Save and sign a completed inspection',
    summary: 'Resume the exact form that was issued. Check the readings and keep a signed copy.',
    example:
      'You have the two-field practice form FI-26 A for WO-26, serial 31, operation 1 · Finish. The readings are 50.02 mm wide and 3.01 mm thick.',
    words: ['Form issue', 'Draft', 'Serial number'],
    terms: 'fill out sign form inspection response evidence print signed form',
    steps: [
      [
        'Find the issue',
        'In **Dynamic Forms → Issued forms**, check the job, serial, operation and revision. Compare the required labels and units with the work.',
      ],
      [
        'Record the width',
        'Enter the observed width **50.02** in mm. It falls between 49.90 and 50.10. Choose **Save draft** if you stop here. Check the response version and reopen this issue to continue.',
      ],
      [
        'Finish and sign',
        'Enter the measured thickness **3.01** mm. It falls between 2.90 and 3.10. Review all required answers. Under your own account confirm the responses and choose **Complete and sign**.',
      ],
      [
        'Check the record',
        'Verify the signer, date and both readings. Use **Print filled form** for a copy. **Earlier response** shows the prior draft. Choose **Return to latest evidence** to see the signed result again.',
      ],
    ],
    outcome:
      'The form retains the draft and the signed result. Signing records the findings. Any job release is a separate decision.',
    fix: [
      'The reading is outside the limit',
      'Keep the observed value. Add notes and tell the supervisor. Check the job, operation and unit before continuing.',
    ],
    see: ['overview-forms', 'design-form'],
  },
  {
    goal: 'setup',
    lesson: 'use-agent-api',
    title: 'Allow one Inventory lookup and end access',
    summary: 'Limit a local agent to one type of read. Compare its answer with the original part.',
    example:
      'A named employee wants an approved local agent to find the sample bracket FAB-001. It only needs permission to find inventory.',
    words: ['Permission', 'Capture'],
    terms: 'agent connections MCP connector process code revoke disconnect',
    steps: [
      [
        'Get a fresh code',
        'Start the approved Companion connector in your local agent on this computer. Run **connection_info**. In **Connections → Agent connections**, enter the **Process code** within two minutes under your own sign-in.',
      ],
      [
        'Limit the approval',
        'Select only **Find inventory**. Choose **Allow for 10 minutes**. Verify that only that lookup appears. Keep the page open.',
      ],
      [
        'Check the answer',
        'Ask for the part number, planning date and generation for a part you may share. Compare all three with **Last answer**. The generation identifies the source used for the lookup.',
      ],
      [
        'End the connection',
        'Choose **Disconnect**. Verify **No active approvals** and the history entry for revocation. From **Last answer**, open the Inventory check for the part. Compare the description and unit.',
      ],
    ],
    outcome:
      'You can follow the read back to the original part and verify that the approval ended.',
    fix: [
      'The answer and Inventory disagree',
      'Compare the source dates and generation. Inventory may have refreshed. Verify the current part and stock unit before using the quantity. Check that revocation was confirmed.',
    ],
    see: ['overview-agent-api', 'find-part'],
  },
  {
    goal: 'floor',
    id: 'instruction-reference',
    lesson: 'use-procedures',
    title: 'Read a linked instruction beside your step',
    summary: 'Check the exact linked revision, then finish your check on the original instruction.',
    example:
      'Step 3 of the bracket job links to GAUGE revision 6. You have already entered the serial number and the first two results. You want to check the gauge picture without losing your place.',
    words: ['SOP', 'Revision', 'Serial number'],
    terms:
      'read here linked child parent procedure nested reference inline open full screen language return timer',
    steps: [
      [
        'Find the link',
        'Open your approved job in **Engineering → Procedures**. At step 3 find **GAUGE** and check that the link says revision 6. Choose **Read here**.',
      ],
      [
        'Check which sheet you are reading',
        '**Your instruction** identifies the bracket job. Read **Reference only** for GAUGE. Check the picture and any warning. If your work timer was already running, it keeps running.',
      ],
      [
        'Make the picture easier to read',
        'Use **Reference language** if available. Check for a notice if the original language appears instead. Choose **Open linked procedure** for more room. The language on the bracket job stays the same.',
      ],
      [
        'Return to the bracket',
        'Use **Back to my steps** or **Close reference**. Confirm the serial and earlier answers. Perform and record step 3 on the bracket job once you know which revision applies.',
      ],
    ],
    outcome:
      'Your first two answers stay in place. Opening the reference records no acknowledgement or result for either instruction.',
    fix: [
      'The link shows revision 6 but another screen says 7',
      'Pause the work and check with your supervisor which revision the job requires. **Refresh reference** checks the linked revision again. It cannot switch the job to a newer drawing or instruction.',
    ],
    see: ['overview-procedures'],
  },
  {
    goal: 'floor',
    id: 'check-reminders',
    lesson: 'use-procedures',
    title: 'Find a scheduled check in Shop reminders',
    summary: 'Open the right date for your station and see when the reminder list last updated.',
    example:
      'Two checks at Bay 4 share the name “Check the fixture”. Yesterday’s is unfinished and today’s is due later. One scan of the station label cannot tell you which date needs attention.',
    words: ['Kamishibai', 'SOP', 'Hold'],
    terms:
      'shop reminders review my work scheduled checks overdue missed today badge count pin pause station reminder',
    steps: [
      [
        'Find your checks',
        'While signed in and connected, choose **Review my work → Shop reminders**. Under **Scheduled checks**, compare the station, job and due date. Times follow the station.',
      ],
      [
        'Open the right date',
        'Look for yesterday’s date. **Missed · Not started** means the deadline passed before anyone started. Choose **Open check** for your assigned date, or **Resume check** for work you began earlier. Check who owns it before doing anything.',
      ],
      [
        'Check the result',
        'If the task is on hold, check with the supervisor. Otherwise choose **Start check** when ready and follow the dated task. After completing it, return to **Shop reminders** and choose **Refresh reminders**. Today’s check has its own date.',
      ],
      [
        'Keep the count nearby',
        'Turn on **Show count on Review my work this session**. While Companion is visible it checks every minute here and every five minutes on other pages. The count can include unfinished lessons if you have them.',
      ],
    ],
    outcome:
      'The completed date leaves the unfinished list. Its original deadline and any late completion stay in task history.',
    fix: [
      'The count shows an exclamation mark',
      'Updates have paused. Bring Companion back into view, check the connection and use **Refresh reminders**. Check the date again before starting work.',
    ],
    see: ['overview-procedures', 'learn-help'],
  },
  {
    goal: 'floor',
    id: 'training-reminders',
    lesson: 'course-learner',
    title: 'Return to your unfinished lesson from Shop reminders',
    summary: 'Use your own sign-in to find the course and see what still needs your trainer.',
    example:
      'Ari passed one of two items in the kit course before lunch. The slip is in the locker. Ari wants to resume the same course without asking for a new assignment.',
    words: ['Assessment', 'Pending', 'Target level'],
    terms:
      'shop reminders review my work my training open lesson resume due today pin count badge course',
    steps: [
      [
        'Open your list',
        'Sign in as yourself and choose **Review my work → Shop reminders** while connected. Find **My training**.',
      ],
      [
        'Match the lesson',
        'Look for the kit course, its due date and **1 of 2 passed**. Choose **Open lesson**. Check the course title and the next item before answering.',
      ],
      [
        'Follow the next action',
        'Finish your own item. If you see **Needs coaching**, ask your trainer for help before another try. If you see **Trainer check**, show the trainer your work.',
      ],
      [
        'Refresh your count',
        'Return to **Shop reminders → Refresh reminders**. Use **Show count on Review my work this session** if you want a reminder while you work elsewhere in Companion. The count can include scheduled checks too.',
      ],
    ],
    outcome:
      'Ari returns to the same assignment with the first pass intact. The unfinished reminder clears when all required items have passed.',
    fix: [
      'My training asks me to link an account',
      'Check your own sign-in and ask the Skills supervisor to link it to your employee record. A coworker’s slip cannot restore your assignment.',
    ],
    see: ['learn-help'],
  },
  {
    goal: 'floor',
    id: 'kanban-partial',
    lesson: 'use-kanban',
    title: 'Record a partial bin refill across two shifts',
    summary: 'Count only what you placed now. Leave the rest on the same request.',
    example:
      'A paired bin needs 20 clips. You put 12 pieces in the bin before shift change. The other 8 are still in Receiving.',
    words: ['Kanban', 'Stock unit', 'Trigger'],
    terms:
      'partial refill partly refilled split delivery single placement amount placed now balance remaining shortage 12 20 bin someone else added parts someone changed this record earlier entry discard old entry recount did my bin refill save lost reply verify original save counted twice',
    steps: [
      [
        'Open the existing request',
        'In **Production → Kanban**, scan either label and choose **Open card** if needed. Check both bin locations, the part, the request number and the 20 EA requested.',
      ],
      [
        'Record the first 12',
        'Count what you put away. Choose **Show refill actions** if needed. Enter **12** in **Amount placed now (EA)**. Check the balance, then choose **Record placement**. Look for **12 of 20 EA placed** and **8 EA still needed**.',
      ],
      [
        'Hand off the balance',
        'Give the next shift the request number. In **Find cards**, set **Refill state** to **Partly refilled** to find it quickly. Both labels open the same request.',
      ],
      [
        'Finish the original request',
        'When the last eight reach the bin, enter **8** and choose **Record placement**. Check **Refilled** and both entries in **Recent refill activity**.',
      ],
      [
        'Someone else added parts while I was typing',
        'At **Someone changed this record**, choose **Refresh**. You typed 6 EA, but **Recent refill activity** shows **+5 EA** and **+7 EA**. Those 12 count. Your 6 did not save. Recount the bin, then choose **Discard old entry**. Use **Record placement** only for pieces you put away that nobody recorded. If a supervisor cancelled the request, the 12 stay recorded and 8 remain unfilled.',
      ],
      [
        'Did my bin refill save?',
        'If you added 7 EA after the first 5 and see **Verify the original save**, check the card, version, 7 EA and request ID. Choose **Verify original save**. If the reply goes missing again, verify that same save. Do not enter 7 again. At **Save confirmed**, choose **Continue**. Check for **12 of 20 EA placed**, **8 EA still needed** and just one **+7 EA** in **Recent refill activity**.',
      ],
    ],
    outcome:
      'One request has two placements, 12 plus 8. The bin now has the full 20-piece refill. Record receiving and stock movements through the usual separate process.',
    fix: [
      'I typed 20 after putting away the last eight',
      'Clear **20**. Enter **8** and choose **Record placement**. If you put away the entire balance, you can skip typing and choose **Confirm bin refilled** with **Amount placed now (EA)** blank. If an earlier entry blocks that button, check activity, recount and choose **Discard old entry** first.',
    ],
    see: ['overview-kanban', 'course-kanban'],
  },
];
