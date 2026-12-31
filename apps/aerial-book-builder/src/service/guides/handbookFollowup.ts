import type { Chapter } from './handbook';

export const followup: Chapter[] = [
  {
    goal: 'quality',
    id: 'instruction-source',
    lesson: 'setup-procedures',
    supervisor: true,
    additional: 'documents',
    title: 'Link a step to page 2 of an approved drawing',
    summary:
      'Give reviewers a way to check the exact source while keeping the drawing in Documents.',
    example:
      'Drawing DW-15 has two pages. Page 1 shows the whole fixture. Detail B on page 2 shows which edge of the bracket faces the blue mark.',
    words: ['SOP', 'Revision', 'Pin', 'Draft'],
    terms:
      'controlled document source link drawing reference page callout PDF original withdrawn replace',
    steps: [
      [
        'Find the step',
        'In **Engineering → Procedures**, open the bracket instruction. Choose **Create revision** and find the step that tells the operator which edge to use.',
      ],
      [
        'Check the drawing',
        'Choose **Link controlled page**. Find **DW-15** and choose the current approval. Check the number and revision. Choose **Next drawing page** and find Detail B.',
      ],
      [
        'Identify the detail',
        'Enter “Detail B, right edge of fixture” under **Drawing detail or callout (optional)**. Choose **Link page 2**. Check that the step shows **DW-15 · Revision 2 · Page 2** for this example.',
      ],
      [
        'Write what the operator needs',
        'Write the permitted action and expected result in the step. A reader can follow those words without seeing the private reference. Keep restricted details in Documents.',
      ],
      [
        'Check the saved reference',
        'Describe the change in **What changed?** and choose **Save draft**. Under **Controlled document sources**, choose **View saved page** to check the page again before signing.',
      ],
    ],
    outcome:
      'A reviewer with Procedures supervision and Documents access can check the exact drawing. The operator’s printed step contains only the work instructions and their approved illustrations.',
    fix: [
      'A new drawing has only one page',
      'The saved link still opens the earlier page. In the draft, choose **Replace document page**, compare the new drawing and select **Link page 1** if it shows the required detail. Check the step and translations again.',
    ],
    see: ['overview-documents', 'course-station-author', 'use-procedures'],
  },
  {
    goal: 'buy',
    id: 'kanban-quote',
    lesson: 'use-kanban',
    supervisor: true,
    additional: 'prepare_purchases',
    title: 'Ask for a supplier quote on the balance of a bin refill',
    summary: 'Check incoming orders before pricing just the pieces still missing from a Buy card.',
    example:
      'The card lists 2 BOX for a full refill of 20 clips. Stores has put away 12. An open purchase order shows 6 EA for the same part. You need to find out where those six will go.',
    words: ['Kanban', 'RFQ', 'PO', 'Stock unit', 'Pack size'],
    terms:
      'Kanban prepare supplier quote partial refill purchase order outstanding balance shortage price boxes pieces',
    steps: [
      [
        'Check the bin request',
        'In **Production → Kanban**, open the **Buy** card. Match the request number and part. Check for **12 of 20 EA placed**. That leaves 8 pieces to put away.',
      ],
      [
        'Check the six on order',
        'Choose **Show refill actions** if needed, then **Check open orders**. Compare the part, line and open quantity. Confirm the destination and arrival date with the buyer. If all six are for this bin and due in time, only two more need pricing.',
      ],
      [
        'Open a draft',
        'Choose **Prepare supplier quote**. If a warning appears, use **Stay on this refill** to investigate or **Open quote draft** after checking the details. Without a warning the draft opens directly.',
      ],
      [
        'Check the quantity yourself',
        'The starting amount is **8 EA**. In this example the buyer confirms six are coming here, so change **Requested quantity** to **2** and keep **EA**. Confirm the supplier’s pack size before changing units.',
      ],
      [
        'Choose the supplier',
        'Check any lines already in the draft. Use **Listed suppliers** to choose whom to ask. Confirm the part, quantity and stock unit before following the usual quote process.',
      ],
    ],
    outcome:
      'The draft asks for a price on two pieces. Opening it sends nothing, places no order and leaves the eight-piece balance on the bin request.',
    fix: [
      'The draft says 8 even though six are on order',
      'Only a recorded placement reduces the bin balance. Check whether the six are really available for this request. If they belong elsewhere, keep all 8 EA on the quote.',
    ],
    see: ['quote', 'purchase-permissions', 'course-kanban'],
  },
  {
    goal: 'quality',
    id: 'instruction-copy',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Post a tracked paper copy and replace it when the revision changes',
    summary:
      'Give one station sheet its own number. Keep the checked PDF and record where the paper went.',
    example:
      'Bay 4 needs a single English copy of revision 3 on the blue fixture board. When revision 4 replaces it, the team needs to know which sheet to take down.',
    words: ['SOP', 'Revision', 'Hold'],
    terms:
      'track a paper copy station print issued PDF confirm placement withdraw replace register binder board history',
    steps: [
      [
        'Open the current approval',
        'In **Engineering → Procedures**, open the current approved instruction from the library. Choose **Print preview**. Under **Copies to print**, choose one language for one procedure. Leave job, operation and serial details out of this station copy.',
      ],
      [
        'Name its destination',
        'Choose **Track a paper copy**. Enter **Bay 4 blue fixture board** in **Where will you put it?** and choose **Review PDF**. Check the location, revision, language and steps. Use **Next PDF page** to inspect every page.',
      ],
      [
        'Keep the reviewed PDF',
        'Choose **Issue this copy**. Look for **Awaiting placement**. Choose **Save issued PDF**, give it a new file name and print one copy. If you close the window, reopen **Procedures → Paper copies** and search for the board.',
      ],
      [
        'Check the physical sheet',
        'Match the printed number to the record. After you post it at that board, choose **Confirm placement → I posted this sheet**. Check for **In use**.',
      ],
      [
        'Replace a superseded sheet',
        'In **Paper copies**, set **Show** to **Needs replacement**. Compare the copy number at the board and take down the older sheet. Choose **Withdraw copy**, explain what happened, then **Record withdrawal**. Issue and post a new copy from revision 4.',
      ],
    ],
    outcome:
      'The register shows where the new copy is in use. Choose **Include withdrawn** and expand **Copy history and print settings** to trace the previous one.',
    fix: [
      'I issued the PDF, then cancelled the save',
      'Find its number in **Paper copies** and choose **Save issued PDF** while it is current. Avoid issuing a second number. Keep a **Reference PDF** away from the station.',
    ],
    see: ['course-station-author', 'overview-procedures'],
  },
  {
    goal: 'quality',
    id: 'instruction-impact',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Check who is affected by an instruction change',
    summary:
      'Find earlier instructions, posted sheets and unfinished checks before you sign a revision.',
    example:
      'GAUGE revision 4 changes where to read the dial. A bracket instruction links to revision 3. A sheet is on the Bay 4 board and yesterday’s check is still open.',
    words: ['Revision', 'SOP', 'Assessment', 'Kamishibai'],
    terms:
      'check who is affected change impact old linked procedures paper copies missed checks tasks training course recheck',
    steps: [
      [
        'Find the revision',
        'In **Engineering → Procedures**, open the draft awaiting review or the current approval. Under **Supervisor review**, check the ID and revision, then choose **Check who is affected**.',
      ],
      [
        'Find instructions that refer to it',
        'In **Who needs to know?**, choose **Instructions**. Compare the revision on the bracket link. Use **Open instruction** to check whether that step also needs a revision.',
      ],
      [
        'Locate the sheet and date',
        'Under **Paper copies**, match the board and number. **Find copy** opens its record. Under **Checks**, match the date, station and operation. Use **Open check** to inspect that exact occurrence before deciding what to do.',
      ],
      [
        'Check the training follow-up',
        'If **Skills** and **Courses** appear, check each target and unfinished assignment. A person can have two targets. If those sections are unavailable, ask a Skills supervisor to check training.',
      ],
      [
        'Check again before signing',
        'Reopen the affected list and choose **Refresh**. If the revision changed, reopen it and check the new list. Arrange the follow-up with the people responsible for each job.',
      ],
    ],
    outcome:
      'You have identified the linked revision, the tracked copy and the unfinished date. Looking at the list leaves the approval, paper, check and training records unchanged.',
    fix: [
      'The board has two sheets but the list shows one',
      'Only tracked copies appear. Match the numbered sheet, then check the station for ordinary printouts too. An issued copy can still be waiting for someone to post it.',
    ],
    see: [
      'course-revision-followup',
      'course-checks',
      'course-procedure-training',
      'course-station-author',
    ],
  },
  {
    goal: 'setup',
    id: 'instruction-rules',
    lesson: 'setup-procedures',
    supervisor: true,
    additional: 'administrator',
    title: 'Choose who can read and approve company instructions',
    summary: 'Limit a folder to the right readers and require an independent reviewer for changes.',
    example:
      'The Cutting team needs a restricted instruction folder. Jules and Robin need to read it. A supervisor who did not write a change must review it.',
    words: ['Permission', 'Revision', 'SOP'],
    terms:
      'company procedures access and approval rules administrator reading groups folder restrictions reviewer independence turn off reader printing Word copies',
    steps: [
      [
        'Open the company rules',
        'As an administrator with Procedures supervision, choose **Engineering → Procedures → Access and approval**. Check the current rules first. For a reviewer on just one draft, choose the reviewer on that draft instead.',
      ],
      [
        'Choose the readers',
        'Under **Reading groups**, choose **Add group**. Enter **Cutting** as the **Group name**, select **Shop / Cutting** in **Folders**, then check Jules and Robin under **Readers**. Verify both already have Procedures access.',
      ],
      [
        'Set up a second pair of eyes',
        'Choose **Approval rules → Add rule**. Enter **Cutting review** in **Rule name** and select the same folder. Leave **Require someone other than the author to approve** on. Leave **Required reviewers** empty if any eligible independent supervisor can sign.',
      ],
      [
        'Check the company print setting',
        'Under **Reading groups**, leave **Allow readers to print and save Word copies** unchanged for a folder change. Clearing it affects all procedures. Readers can still view the steps where allowed. Confirming **Revoke links now** under **Visitor links → Revoke access** stops both visitor views for one guide. Saved and printed copies stay with their recipients.',
      ],
      [
        'Read the effect before saving',
        'Choose **Review changes**. Compare the readers, folder and affected tasks. If an assigned check would become unavailable, go back and resolve the mismatch first.',
      ],
      [
        'Check the result',
        'Enter **Reason for this change**, choose **Save rules** and have the readers refresh. Check an allowed account and a restricted one against the same folder and its station code.',
      ],
    ],
    outcome:
      'The rule also covers subfolders. Jules and Robin can read matching instructions when all applicable groups allow them. An independent supervisor must approve a matching change.',
    fix: [
      'A member of Cutting still cannot open a sheet',
      'Check Procedures access and every matching reading group. An older approved folder, a tag or a linked instruction can bring another group into scope. A reader must satisfy all matching rules.',
    ],
    see: ['overview-procedures', 'permissions', 'rollout-systems'],
  },
  {
    goal: 'quality',
    id: 'instruction-layout',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Add an inspection step and check the draft for missing details',
    summary: 'Start with an inspection layout and use the draft check to jump to a missing unit.',
    example:
      'Step 1 already shows how to line up two marks. Step 2 needs the gap measured with gauge G-3. The approved range in this practice example is 2.9 to 3.1 mm.',
    words: ['SOP', 'Draft', 'Revision'],
    terms:
      'use a layout inspection headings template check draft missing unit measurement limits critical warning translations',
    steps: [
      [
        'Start step 2',
        'Open the draft in **Engineering → Procedures**. On the original language tab, choose **Use a layout**. Set **Layout** to **Inspection**. Change **Detail heading 1** to **Gauge**. Check the proposed step number and choose **Add 1 step**.',
      ],
      [
        'Write the check',
        'In **Instruction**, enter “Measure the gap between the marks.” Enter “The gap is 2.9 to 3.1 mm” in **Expected result**. Fill **Gauge** with **G-3** and **Acceptance criteria** with the approved range.',
      ],
      [
        'Enter the limits',
        'Choose **Measurement** under **Required check**. Enter **2.9** in **Minimum** and **3.1** in **Maximum**. For this practice draft, leave **Unit** blank until the next step.',
      ],
      [
        'Find the omission',
        'Choose **Check draft**. In **Complete before saving**, select the missing measurement unit for step 2. Enter **mm** where the editor takes you. Run **Check draft** again.',
      ],
      [
        'Check what still needs judgement',
        'Read **Review before approval**. Compare warnings and translated values with the original requirements. Complete the remaining fields, explain **What changed?** and choose **Save draft** when ready.',
      ],
    ],
    outcome:
      'Step 2 has the gauge, the unit and both limits. A clear draft check still leaves the technical review and approval to people.',
    fix: [
      'The new step has headings but no instructions',
      'Layouts supply prompts. For another similar step, try **Headings from step** and enter a new step title. Fill in its own instructions, warnings, results and translations.',
    ],
    see: ['course-station-author', 'use-procedures'],
  },
  {
    goal: 'quality',
    id: 'instruction-narration',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Narrate a short screen demonstration for one step',
    summary:
      'Record your own explanation, listen to it and decide whether the whole take belongs in the draft.',
    example:
      'A reviewer needs to show where to find the revision letter on a sample drawing. A ten-second explanation and a written check will help someone working at a noisy station.',
    words: ['SOP', 'Draft', 'Revision'],
    terms:
      'narrate my screen record microphone voice spoken explanation playback permission audio silent trim discard',
    steps: [
      [
        'Prepare one window',
        'In the procedure draft, choose **Edit photo or video** on the revision step. Open only the authorized sample drawing for the demonstration. Close unrelated messages and find a quiet place away from other voices.',
      ],
      [
        'Choose your microphone for this take',
        'Choose **Narrate my screen**. Select the sample window and allow the microphone if prompted. Computer sound stays off. Wait for **Recording screen and microphone** and the timer.',
      ],
      [
        'Show the letter',
        'Point to the revision and say “Compare this letter with the revision on your job sheet.” Choose **Stop recording**. Recording ends automatically at 59 seconds.',
      ],
      [
        'Listen before attaching',
        'Play the entire recording. Check that your words are clear and no private messages or other voices slipped in. If anything is wrong, choose **Discard recording** and start a fresh take.',
      ],
      [
        'Keep the right copy',
        'Choose **Attach with narration** to keep the whole take. **Edit a silent copy** removes the sound for trimming and markup. Add a description and a written revision check so the step also works on paper.',
      ],
    ],
    outcome:
      'The draft includes the reviewed recording. Everyone allowed to view the step can hear the attached narration when they play it.',
    fix: [
      'The microphone permission was declined',
      'That take cannot include your voice. Check the microphone permission before starting again. To make an intentionally silent demonstration, choose **Record screen** and write the explanation in the step.',
    ],
    see: ['course-station-author', 'overview-procedures'],
  },
  {
    goal: 'quality',
    id: 'instruction-stills',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Find stills in a video and turn two pictures into draft steps',
    summary:
      'Choose clear views from a local demonstration. Adjust the frame, write the approved words and review the sequence.',
    example:
      'The recording shows the clip before and after fitting. At 6.2 seconds a hand covers the blue line. At 6.450 seconds the line is visible again.',
    words: ['SOP', 'Draft'],
    terms:
      'steps from video find stills scene changes frame seconds MP4 WebM multiple steps adjust reorder sequence suggested thumbnails',
    steps: [
      [
        'Pick the recording',
        'In **Engineering → Procedures**, open the draft in its original language. Choose **Steps from video**. Under **Local demonstration**, choose an authorized MP4 or WebM up to 256 MiB.',
      ],
      [
        'Look for useful pictures',
        'Choose **Find stills** to look for scene changes on this device. It can suggest up to eight pictures. **Stop search** leaves the slider at your earlier position. You can also choose a frame by hand.',
      ],
      [
        'Name the first action',
        'Select the picture showing the loose clip. Check the large view. Enter **Align the clip** in **Step name** and choose **Review step**. Remove an unwanted suggestion with its ×.',
      ],
      [
        'Adjust the second frame',
        'Choose the fitted clip. Enter **6.450** in **Frame seconds** and check the blue line. Enter **Check the blue line** and choose **Review step**. Use **Include a silent clip** only when a short view of the motion helps.',
      ],
      [
        'Review before adding',
        'Under **Review sequence**, enlarge both frames and check for private details. Use the arrows to put alignment first. Choose **Add 2 steps to draft**. Complete the action, expected result, warnings and translations for each step.',
      ],
    ],
    outcome:
      'The draft gains the two reviewed steps in the chosen order. Unused suggestions stay out. The original recording stays on this computer.',
    fix: [
      'No clear scene changes were found',
      'A steady camera, quick movement or flashing picture can make suggestions unhelpful. Use the slider and **Frame seconds**. Videos under 1.2 seconds or over 5 minutes also need manual selection.',
    ],
    see: ['course-station-author', 'overview-procedures'],
  },
  {
    goal: 'quality',
    id: 'skills-session',
    lesson: 'setup-skills',
    supervisor: true,
    title: 'Save a training group and record two practical observations',
    summary:
      'Bring people from different shifts together and record the result each person actually demonstrated.',
    example:
      'Jules and Robin need level 3 for the GAUGE skill. Jules measures between the inside faces independently. Robin measures the outside and needs coaching.',
    words: ['Assessment', 'Target level', 'Work center'],
    terms:
      'skills groups sessions saved roster course group targets observe witnessed result practical coaching history',
    steps: [
      [
        'Choose the people',
        'In **Production → Skills → People**, check the names and employee IDs. For this example both already have active employee records and the GAUGE course is available.',
      ],
      [
        'Save the roster',
        'Choose **Groups & sessions → New group**. Enter **GAUGES** in **Group ID** and **Gauge team** in **Group name**. Select Jules and Robin by ID. Choose **Save group**.',
      ],
      [
        'Check the targets',
        'Look under **Current coverage**. If neither has a target, choose **Set group targets**, select the GAUGE course and use **Preview targets**. Check both names and level 3 before **Save 2 targets**. Use **Schedule group course** instead when each person needs a course and slip.',
      ],
      [
        'Record Jules’s demonstration',
        'Choose **Observe GAUGE**, then **Record observation** beside Jules. Set **Observed level** to **3**. Enter your **Assessor name** and describe the inside measurement. Confirm you saw this work and choose **Record result for Jules**.',
      ],
      [
        'Record Robin separately',
        'Choose Robin’s row. Enter the demonstrated level, for example **1**, and the outside measurement mistake. Confirm only what you witnessed. Save that result and open **Session history** to check both entries.',
      ],
    ],
    outcome:
      'Two observations are recorded. Only Jules meets the level 3 target. Later changes to the group leave the original session roster and evidence intact.',
    fix: [
      'A person cannot be selected for an observation',
      'Check for an existing target or an unfinished course for that skill. Finish the assigned course through the learner and trainer workflow. For a saved session on the same roster, use **Continue observations**.',
    ],
    see: ['course-training', 'use-skills'],
  },
  {
    goal: 'quality',
    id: 'skills-matrix',
    lesson: 'setup-skills',
    supervisor: true,
    title: 'Build a named skills matrix for one team',
    summary: 'Compare the team’s required level with each employee’s current result.',
    example:
      'The morning team needs independent clip inspection at level 3. Nia has a current level 3 assessment. Ari has a current level 2 assessment and an individual target of 2.',
    words: ['Target level', 'Assessment', 'Version'],
    terms:
      'named matrices accountable supervisor skills levels with gaps coverage create copy archive refresh qualifications',
    steps: [
      [
        'Start a saved view',
        'In **Production → Skills → Named matrices**, search for **Bay 4 morning** first. If the team has no saved view yet, choose **New matrix**.',
      ],
      [
        'Name the team',
        'Enter **Bay 4 morning** in **Matrix name**. Choose the **Accountable supervisor**. Other Skills supervisors can see this matrix too.',
      ],
      [
        'Set one expectation',
        'Select Nia and Ari by ID. Find **Inspect clip** and set its **Required level** to **3**. Check all four descriptions. For level 3, use “Inspect a clip without help.” Check for two people and one skill before **Save matrix**.',
      ],
      [
        'Read a cell',
        'Look for **1 of 2 qualified** under the skill. Ari’s **2 / 3** compares the current result with this matrix’s requirement. Open that cell to check the individual record. Use **Show people → With gaps** to focus on people who need help.',
      ],
      [
        'Reuse the selection',
        'Choose **Refresh coverage** after new evidence is recorded. For the evening team, use **Copy matrix**, change the name and replace the morning roster before saving.',
      ],
    ],
    outcome:
      'Nia meets the team requirement. Ari meets the individual target and still falls short for this team. Saving or copying a matrix leaves both personal records and account permissions unchanged.',
    fix: [
      'Filtering to Ari still shows the whole team total',
      'The filters hide rows while the totals cover the whole matrix. Check the visible person’s cell. **Previous version** shows earlier selections. Choose **Current matrix** for live coverage.',
    ],
    see: ['overview-skills', 'course-training'],
  },
  {
    goal: 'quality',
    id: 'skills-requalify',
    lesson: 'use-skills',
    supervisor: true,
    title: 'Reassign a revised course to learners who need to requalify',
    summary:
      'Check the new edition and give affected employees a fresh assignment without losing earlier results.',
    example:
      'The gauge instruction changed at revision 2 and requires another demonstration. Jules passed the earlier course. Robin started it yesterday. Both need the revised edition.',
    words: ['Revision', 'Assessment', 'Target level', 'Pending'],
    terms:
      'requalification retraining required affected learners reassign new course edition procedure change replacement sign off verification',
    steps: [
      [
        'Find the affected people',
        'In **Production → Skills → Courses**, find the gauge course and choose **Affected learners**. Under **Show learners**, choose **Retraining required**. Check which revision first required the new assessment.',
      ],
      [
        'Verify the edition',
        'Check the course and linked instruction. If the procedure is out of date, use **Edit course**, update the linked item and questions, then save and check the affected list again. A later spelling fix can leave revision 2’s requirement in force.',
      ],
      [
        'Select Jules and Robin',
        'Match the employee IDs. For a longer list, **Select eligible on this page** covers only the current page. Clear the search and choose **Selected only** to check the whole selection.',
      ],
      [
        'Sign the reason',
        'Enter the **New session (optional)** and **New due date (optional)** if needed. A blank due date clears the earlier target dates. Enter **Reason for reassignment**, sign under **Supervisor signature** and choose **Preview reassignment**.',
      ],
      [
        'Read both rows',
        'Check for **Keep completion and reassign** beside Jules and **Close and replace** beside Robin. Compare targets and dates. Confirm the review, then choose **Reassign 2 learners**. Give each person their own new slip. Follow the assignments through any trainer checks.',
      ],
    ],
    outcome:
      'Jules’s completed course stays in history. Robin’s unfinished assignment closes with its earlier evidence intact. Both begin the full new edition. Reassignment alone earns no new level.',
    fix: [
      'The preview will not accept a learner',
      'Check the current edition, active sign-in, reading access and required skills. Keep the earlier assignment until you can review the replacement. For a missing save reply, use **Verify original save** before trying again.',
    ],
    see: ['course-training', 'setup-skills', 'course-learner'],
  },
  {
    goal: 'quality',
    id: 'skills-course-link',
    lesson: 'course-training-records',
    supervisor: true,
    title: 'Share a private course link with one learner',
    summary:
      'Prepare a message for one assignment and check the recipient before sending it in your app.',
    example:
      'Ari and Bo both need Pick the matching bag. Ari needs a link on a work phone. Your messaging app still has a conversation with Bo open. Which person should receive this link?',
    words: ['Pending'],
    terms:
      'skills email a training link text a learner a link SMS WhatsApp send lesson URL personal course link share privately draft replace revoke',
    steps: [
      [
        'Find Ari’s assignment',
        'Open **Production → Skills → Assignments** as a supervisor. Match Ari’s employee ID, course revision and due date. Choose **Course link** on Ari’s unfinished assignment. Check **People** if Ari’s Windows account still needs linking.',
      ],
      [
        'Make one private link',
        'In **Personal course link**, choose **Create link**. Read **Private link active until**. Keep the link between you and Ari. For a message you are writing yourself, use **Copy private link** and paste it into a private message to Ari.',
      ],
      [
        'Prepare a message',
        'For a draft, choose **Email**, **Text message** or **WhatsApp**. Enter Ari’s email address or a mobile number starting with + and the country code. Choose **Open draft**. Companion does not send the message.',
      ],
      [
        'Check before sending',
        'Read the recipient in the messaging app. If it says Bo or shows a group, discard the draft. Send from your app only when Ari is the sole recipient. If the link reached the wrong person, choose **Revoke → Revoke link** in Companion.',
      ],
      [
        'Check that Ari can start',
        'Ari opens the link on a work device using Ari’s own Windows account and chooses **Open my course**. Ask Ari to check the name and course before starting. No station code is needed. Leaving the tab signs Ari out.',
      ],
    ],
    outcome:
      'Only Ari should receive the link. If Bo’s conversation opened, the correct result is a discarded draft. After Ari starts, check **Assignments** for progress.',
    fix: [
      'I closed the window and cannot copy the link again',
      'Open **Course link** for Ari. If a link is still active, choose **Replace → Replace link** to issue a new one. The old link stops working. If the phone cannot sign in or the lesson needs an original document, use **My training** in Companion on a work computer.',
    ],
    see: ['course-learner', 'setup-skills'],
  },
  {
    goal: 'quality',
    id: 'skills-phone-signatures',
    lesson: 'course-training-records',
    supervisor: true,
    title: 'Collect two signatures on a phone or tablet and save the assessment',
    summary:
      'Review a demonstration together, collect both drawings and finish the training record on the computer.',
    example:
      'Jules demonstrated the GAUGE skill independently. The phone says Both signatures received. Has level 3 been saved yet?',
    words: ['Assessment', 'QR code', 'Target level'],
    terms:
      'skills pair a tablet sign on a phone or tablet two signatures on a phone trainer operator witness paired device draw signature QR code check phone save grade',
    steps: [
      [
        'Prepare the assessment',
        'Open **Production → Skills → Matrix** as a supervisor. Select the cell for Jules and GAUGE. Set **Assessed level** to **3** for this demonstration. Check **Assessed on** and **Evidence type**. Under **Training evidence**, describe what Jules did without help.',
      ],
      [
        'Pair the work device',
        'Choose **Sign on a phone or tablet**. Review the person, skill, level and evidence before choosing **Make phone code**. Use your work account on both devices. Scan the private QR code while the timer is running. Compare the four characters on both screens. Stop if the code or result differs.',
      ],
      [
        'Sign together',
        'Read the result together. The trainer draws under **Trainer signature** and Jules draws under **Operator signature**. Each person signs their own name. Check **We both reviewed this result** only when true, then choose **Send both signatures**.',
      ],
      [
        'Finish on the computer',
        'Choose **Check phone**. When **Both signatures received** appears, check both names. The grade is still pending. Check **I verified this evidence** only after checking the result against the work and any listed revision. Choose **Record assessment** once.',
      ],
      [
        'Check the saved grade',
        'Look for **Assessment saved**. Reopen the matrix cell and check Jules’s level, assessment date and signatures against the demonstration.',
      ],
    ],
    outcome:
      'The phone message confirms that the drawings arrived. Jules’s level 3 is saved when the computer confirms **Assessment saved**. If you stopped at the phone message, return to the open assessment to finish.',
    fix: [
      'The code expired or the wrong result appeared',
      'Choose **Close code** to discard the signatures. Correct the assessment before making another code. A new code cancels the previous request. Compare the new code and have both people sign again.',
    ],
    see: ['overview-skills', 'course-training'],
  },
  {
    goal: 'quality',
    id: 'skills-batch-certificates',
    lesson: 'course-training-records',
    supervisor: true,
    title: 'Match and attach several PDF certificates to training records',
    summary:
      'Check each file against the employee, skill and latest assessment before attaching it.',
    example:
      'Two employees named Sam have GAUGE assessments. One certificate is named E-18__GAUGE.pdf. The other is named scan.pdf and shows employee E-19. How can you keep the records separate?',
    words: ['Assessment'],
    terms:
      'skills upload certificates match training PDFs attach several certificates batch bulk files duplicate PDF no match employee ID external certificate',
    steps: [
      [
        'Select the files',
        'Open **Production → Skills → Matrix → Upload certificates** as a supervisor. Use **Choose PDFs** to select both files. A batch can contain up to 50 PDFs of up to 8 MB each. Each supervisor can upload 64 MB in 24 hours.',
      ],
      [
        'Check the suggested match',
        'A filename with the employee ID, two underscores and the skill ID suggests a match. Choose **Review PDF** for **E-18__GAUGE.pdf**. Compare the certificate with the employee ID and skill. Check the assessment date and version on the row. Close the preview.',
      ],
      [
        'Resolve a missing match',
        'For **scan.pdf**, use **Review PDF** to confirm E-19. If the row says **No match**, open **Choose a training record**. In **Employee, skill or SOP**, search for **E-19** and select the GAUGE record. Check the latest assessment again. Both rows say Sam, so use the IDs.',
      ],
      [
        'Review each row',
        'Check **Reviewed** for each correct match. If you see **Duplicate PDF** or **Same assessment twice**, remove the extra file or correct the selection first. Leave a doubtful match unchecked. Use **Attach reviewed PDFs** only when the count for this example is **2**.',
      ],
      [
        'Verify both attachments',
        'Look for **Attached** on each row. Use **View certificate** to confirm that E-18 and E-19 have the correct files. If a row says **Certificate already on file**, leave it alone and check the existing evidence.',
      ],
    ],
    outcome:
      'Two PDFs are attached to two different assessments. Both grades and signatures are unchanged. Adding a file grants no new level or approval.',
    fix: [
      'Only one file attached',
      'Keep the attached row. For **Assessment changed**, select the training record again and review the latest evidence. For **Check the file and retry**, confirm the original match and use **Attach reviewed PDFs** for just the unresolved file. Leave a file aside if there is no recorded assessment.',
    ],
    see: ['overview-skills', 'setup-skills'],
  },
  {
    goal: 'quality',
    id: 'instruction-writing',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Turn rough notes into two steps with the Writing assistant',
    summary:
      'Keep a warning and a result with the action they describe. Compare the proposed wording before using it.',
    example:
      'A trainer’s note says “Please perform a check of clip A-1.” The mark must line up with the slot. The second action is to record the clip number.',
    words: ['Draft', 'SOP', 'Revision'],
    terms:
      'writing assistant rough notes plain wording direct wording rewrite separate actions organize improve steps expected result warning offline',
    steps: [
      [
        'Start with an empty step',
        'In **Engineering → Procedures**, open an English draft. On the original language tab, choose **Writing assistant**. If you see a comparison of the current step, choose **Start from notes**.',
      ],
      [
        'Type the first action',
        'In **Rough notes**, enter “Please perform a check of clip A-1.” Start a new line with **Expected:** and type “The mark lines up with the slot.” Put any approved warning on its own line starting with **Warning:**.',
      ],
      [
        'Separate the next action',
        'Leave a blank line. Enter “Record the clip number.” Choose **Review steps**. Check that the first result stays beside clip A-1 and the second action has a separate step.',
      ],
      [
        'Compare the words',
        'Read **Original note** next to the choices. In this example **Direct wording** gives “Check clip A-1.” Verify the part ID, warning and every limit. Choose **Keep original wording** whenever the change would alter the meaning.',
      ],
      [
        'Complete the draft',
        'Check both titles and the proposed step numbers. Choose **Add 2 steps to draft**. Enter the expected result for the second step and check all translations. Choose **Check draft** before saving.',
      ],
    ],
    outcome:
      'The draft has two editable steps. The result about the mark belongs to the first one. The author still supplies the missing result and checks technical accuracy.',
    fix: [
      'A warning went with the wrong action',
      'Choose **Back to notes**. Keep the action and its warning together, then leave a blank line before the next action. Wording suggestions work in English. Other languages can still use the notes to organize steps.',
    ],
    see: ['course-station-author', 'overview-procedures'],
  },
  {
    goal: 'quality',
    id: 'document-intake',
    lesson: 'upload-document',
    supervisor: true,
    title: 'Start a controlled copy from a linked SharePoint file',
    summary: 'Check the exact original before bringing a synced file into Documents for approval.',
    example:
      'The team has two files called DW-26-A.pdf. The approved drawing for the fixture must show four holes. The Press 2 folder has a different drawing with the same filename.',
    words: ['Revision', 'Version', 'Pin', 'Permission'],
    terms:
      'linked documents intake SharePoint start controlled copy PDF PNG JPEG OneDrive synced original approval filename fingerprint',
    steps: [
      [
        'Find the original',
        'As a Documents supervisor, finish or cancel any open document draft or batch. Open **Engineering → Documents → SharePoint**. In the linked folder, select **DW-26-A.pdf**. Choose **Load preview** if offered. Check the folder, drawing number and four holes.',
      ],
      [
        'Check permission to keep it',
        'Choose **Start controlled copy**. Compare the folder, exact filename and file size. The long **SHA-256** value identifies the file contents. Even in Practice, the linked file is real. Continue only if you may retain the file and its name.',
      ],
      [
        'Check the new document',
        'Check **I checked this file and may keep a copy with this filename** and choose **Continue to new document**. Compare **Document number**, **Revision label** and **Title** with the drawing. Use **DW-26** and **A** for this example.',
      ],
      [
        'Keep the source accurate',
        '**Source** starts at **Other** because the file came from a synced folder. Check the name under **Source reference**. Use **SharePoint** as the source only if you can verify its item ID and version. Enter **Reason for approval**.',
      ],
      [
        'Compare before signing',
        'Choose **Review revision**. This sends a private copy for validation. Check the drawing again, including its four holes, revision and fingerprint. If authorized and correct, confirm your review and choose **Approve revision**.',
      ],
    ],
    outcome:
      'Documents retains revision A. The original in the synced folder stays unchanged. Pin the approved revision to a job separately when needed.',
    fix: [
      'The original changed after I reviewed it',
      'Close the draft, refresh the SharePoint view and inspect the new original again. Start with a fully loaded PDF, PNG or JPEG up to 8 MiB. A matching name alone cannot confirm a matching file.',
    ],
    see: ['course-linked-library', 'course-documents', 'use-documents'],
  },
  {
    goal: 'quality',
    id: 'instruction-handover',
    lesson: 'setup-procedures',
    supervisor: true,
    title: 'Share a draft and have two supervisors review in order',
    summary:
      'Hand a wording change to a colleague, then route the finished revision to the right people.',
    example:
      'Morgan has updated a Bay 4 picture. Jules must check the Spanish wording before Quality reviews the completed instruction. Two different supervisors will sign the final revision.',
    words: ['SOP', 'Draft', 'Revision', 'Permission'],
    terms:
      'share a draft shared with me handover note review in order named reviewers two signatures sign first review approval',
    steps: [
      [
        'Choose a colleague',
        'Open the Bay 4 draft in **Engineering → Procedures**. Choose **Share a draft** and select Jules. A colleague must already be a Procedures supervisor.',
      ],
      [
        'Leave a useful note',
        'Enter a handover note such as “Check the Spanish warning on step 2 against the new photo.” Use the note for supervisors. Put anything operators need in the instruction itself. Complete **What changed?** and choose **Save draft**.',
      ],
      [
        'Continue from the shared copy',
        'Jules opens **Procedures → Shared with me**, checks the ID, revision and note, then chooses **Create revision**. Compare the picture with both languages and make any needed corrections before starting sign-off.',
      ],
      [
        'Set the review order',
        'Check the company rules. Select **Use required reviewers** if offered. For this example, set **Required supervisor reviews** to **Two different supervisors** and check **Choose who must sign**. Verify **Reviewer 1** and **Reviewer 2**, choose **Review in order** and select **Save draft**.',
      ],
      [
        'Follow both signatures',
        'Each reviewer opens the same revision with their own account and checks every language. The first adds a review note and chooses **Sign first review**. The second reviews the work independently and chooses **Approve revision** when it is ready.',
      ],
    ],
    outcome:
      'The earlier approval stays in use until both signatures are recorded on the same revision. The handover note stays with the supervisors.',
    fix: [
      'The second reviewer cannot approve yet',
      'Check the named order and revision number. A new save starts a fresh review. If a correction created another draft, the first reviewer needs to check and sign that revision too.',
    ],
    see: ['course-station-author', 'overview-procedures', 'course-procedure-training'],
  },
  {
    goal: 'buy',
    id: 'kanban-inquiry',
    lesson: 'use-kanban',
    supervisor: true,
    additional: 'prepare_purchases',
    title: 'Prepare a supplier email for an open Kanban refill',
    summary: 'Check the pieces needed and copy a price inquiry into an unsent email draft.',
    example:
      'A Buy card requests 20 clips. Stores placed 12 and no incoming order covers the rest. The card shows 2 BOX for a full refill, but you need a price and delivery date for just 8 pieces.',
    words: ['Kanban', 'Stock unit', 'Pack size', 'PO'],
    terms:
      'prepare supplier email inquiry copy message unsent draft recipient addresses BCC CC clipboard contact availability',
    steps: [
      [
        'Check the request',
        'In **Production → Kanban**, open the Buy card with the saved supplier email. Choose **Show refill actions** if needed. Check the request number and the 12 pieces already placed. Use **Check open orders** to see whether incoming stock could cover the balance.',
      ],
      [
        'Check the proposed message',
        'Choose **Prepare supplier email**. Compare the supplier and part. Under **Note for supplier (optional)**, enter “Please confirm the earliest delivery date.” Read **Message preview**. The requested quantity should be **8 EA**.',
      ],
      [
        'Check before copying',
        'Confirm **I checked the supplier, quantity, incoming orders and message** when true. In your email app, open a new unsent message. Use **Copy To** and paste into **To** before copying another field.',
      ],
      [
        'Keep private addresses private',
        'Use **Copy CC** if needed. If a private list is present, use **Show BCC → Copy BCC** and paste it only into **BCC**. Check each address in its own field.',
      ],
      [
        'Finish the unsent draft',
        'Use **Copy subject** and **Copy message** separately. To keep the subject and body together for review, use **Copy email draft**. Neither message option includes addresses. Check your draft, then choose **Close and clear** in Companion to clear the local note.',
      ],
    ],
    outcome:
      'The email draft asks about eight pieces. Companion has sent nothing, created no quote or purchase order and left the refill status unchanged.',
    fix: [
      'The message still asks for all 20 pieces',
      'A typed placement has no effect until you record it. Check the bin and recent activity first. After a confirmed placement, reopen the inquiry. Incoming orders never automatically reduce the requested amount.',
    ],
    see: ['quote', 'purchase-permissions', 'course-kanban'],
  },
];
