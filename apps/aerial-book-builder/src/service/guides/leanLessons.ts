/** These lessons stay usable at a station without a local video. Examples use practice records. */
export const leanLessons = [
  {
    id: 'overview-kanban',
    kind: 'overview',
    page: 'kanban',
    title: 'Kanban overview',
    summary: 'Find a bin, preview its pull card and print the matching labels.',
    terms:
      'tour basics introduction replenishment stockroom two bin label barcode QR bulk batch TSV XLSX CSV PDF reprint filter tags grouping photo print queue status approval',
    steps: [
      [
        'Find the right bin',
        'Open **Kanban** under Production. In **Find cards**, enter a part, bin, source, barcode, tag or card ID. Use **Filters** to group the list or choose **Photo view**. Check the destination and stock unit before selecting a row.',
      ],
      [
        'Set up the card',
        'Supervisors can choose **New card**, **Duplicate** for a different bin, or **Import cards** for up to 100 new rows. Keep IDs like 007 as text. Enter the count that triggers a pull and the amount to bring. A second bin shares the signal. Use **Edit selected** to review changes to several cards.',
      ],
      [
        'Preview the batch',
        'Select up to 50 IDs. Choose **Add to print queue** to print later or **Preview selected** to check a batch now. A two-bin set has one pull card and two bin labels. Check the cut size, QR action, quantities, version and any pack conversion.',
      ],
      [
        'Replace the labels',
        'Choose **Print or save PDF**. Match the paper size, use portrait at 100% and turn off headers and footers. After replacing every old copy, a supervisor can choose **Confirm labels placed** to clear the batch from **Labels due**.',
      ],
    ],
    outcome:
      'Both bin labels share one refill. The pull card can also open a procedure or supplier details. The placement list stays open until a supervisor confirms it.',
    tip: 'If the template is too small, increase the cut size. Test one card with the station scanner before printing a batch.',
    related: ['setup-kanban', 'use-kanban', 'overview-procedures'],
  },
  {
    id: 'setup-kanban',
    page: 'kanban',
    title: 'Make and print a new Kanban card for a bin',
    summary:
      'Set a refill trigger, print a pull card and bin label, or replace a damaged label on an existing bin.',
    terms:
      'supervisor create add set up new bin card print replacement reprint damaged torn missing lost faded sticker label barcode QR single bin location replenishment quantity stock unit source PDF',
    steps: [
      [
        'Check for an existing card',
        'Open **Production** → **Kanban**. Search **Find cards** for the part or location. For a damaged label, match the bin, open the existing card ID and choose **Preview labels**. For a new refill signal, a Kanban supervisor chooses **New card**.',
      ],
      [
        'Identify the bin',
        'Enter a unique **Card ID** and the **Part number**. In this example, BIN-25 holds CLIP-25. Leave **Setup** on **Single bin**, enter Bay 4 in **Destination area** and B3 in **Bin**. Check the actual location before continuing.',
      ],
      [
        'Set the refill quantities',
        'Check **Stock unit** first. For this example, enter 10 in **When this many remain** and 30 in **Replenish this many**. That means request 30 EA when 10 EA are left. Choose **Move** under **Supply action** and enter Stores in **Source area**.',
      ],
      [
        'Save and check the version',
        'Check **Live preview**. Add a photo if useful. You can leave its description blank. Choose a tag from **Settings** or type one if your administrator allows new tags. Pick a color and choose Standard or Write-on. Choose **Save card**. If **Send for review** appears, enter a change note. A different supervisor must open **Reviews** and approve it before printing. On the released card open **Preview labels**. Check both copies. BIN-25 version 1 has the code KB/BIN-25/1.',
      ],
      [
        'Print a set or replace a damaged label',
        'Keep **Pull cards and matching bin labels** for a new bin. For a torn sticker choose **Bin labels**, **First bin only** or **Second bin only** under **Template**. Match **Paper** to the printer. Use **Print cut lines** for dashed cutting guides on smaller pieces. Choose **Print or save PDF**. Print portrait at 100% with headers and footers off.',
      ],
      [
        'Fit the copies',
        'After checking the paper, a supervisor can choose **Confirm printed**. Remove old copies, fit the replacements and test the code against the ID and version. Choose **Confirm labels placed** only after the current set is in place. This clears **Labels due**.',
      ],
    ],
    outcome:
      'The bin and its pull card share the same refill signal. A reprint keeps the existing ID and version.',
    warning:
      'Use **Revise card** only when the card details change. Creating another ID for a damaged label would give the bin a second refill signal.',
    related: ['use-kanban', 'overview-kanban'],
  },
  {
    id: 'use-kanban',
    page: 'kanban',
    title: 'Request a refill and close it once',
    summary: 'Follow one two-bin request through supply follow-up and physical refill.',
    terms:
      'scan empty bin duplicate pull request refill restock reorder ordered supplier purchase reference expected date stale version',
    steps: [
      [
        'Open the label',
        'In **Kanban**, scan or type the printed code and press Enter. Check the version, part and bin. Replace obsolete labels. An SOP or supplier code opens that action first. Choose **Show refill actions** only if the bin needs stock.',
      ],
      [
        'Request once',
        'At the trigger, choose **Request refill** and check the quantity. In the example, 20 EA remain and the refill is 40 EA. Wait for **Requested** and the request number.',
      ],
      [
        'Check the other bin',
        'Open the second label. The same request number covers both bins. If a save is uncertain, choose **Verify original save** first. Requested the wrong part? Give the request number to a Kanban supervisor. Check with Stores or the buyer first. Cancelling a refill does not stop a move or order. To cancel, the supervisor opens **Cancel this request**, enters a **Reason** and chooses **Cancel request**.',
      ],
      [
        'Follow up with supply',
        'For **Buy**, a Kanban supervisor with Purchasing access can choose **Check open orders**. Check the remaining quantity and dates before linking a line. Copying an inquiry never sends it. If supply is arranged separately, a supervisor chooses **Mark reordered** for a manual purchase, **Mark work arranged** for Make or **Mark move arranged** for Move. To add a PO or date later, a supervisor with Purchasing access can choose **Update supply details** only if no order line is linked.',
      ],
      [
        'Confirm the physical refill',
        'Check the part and bin. For the whole balance, leave **Amount placed now** blank and choose **Confirm bin refilled** when enabled. For a partial delivery, enter only what you put away and choose **Record placement**. Check the balance. Ask again only after **Refilled** and the next trigger.',
      ],
    ],
    outcome:
      'The same request number runs from the initial pull through the refill. Recent refill activity shows the sequence.',
    warning:
      'Kanban never creates an order, receives a delivery or changes the inventory balance. Complete those steps through the authorized process.',
    related: ['setup-kanban', 'overview-kanban', 'use-procedures'],
  },
  {
    id: 'overview-procedures',
    kind: 'overview',
    page: 'procedures',
    title: 'Procedures overview',
    summary: 'Open an approved work instruction, choose a language and preview the paper copy.',
    terms:
      'tour introduction basics SOP procedure station QR translation photo warning print PDF revision approval work instructions',
    steps: [
      [
        'Find an instruction',
        'In **Procedures**, search for the title, station, part, operation or ID. A station code opens the current approved instruction. A supervisor may also see a private draft in the list.',
      ],
      [
        'Check the revision',
        'Compare the ID and revision with the job. If they differ, stop and ask which revision applies. Use **Revision history and comparison** to review changes.',
      ],
      [
        'Read in your language',
        'Choose **Language** before entering results. Read each warning and expected result. Use **Next step** to advance or **All steps** for the whole sequence.',
      ],
      [
        'Preview the page',
        'Choose **Print preview** for an approved instruction. Check the revision, language and warnings before **Print or save PDF**. A printed station QR opens the current revision, which can change after printing.',
      ],
      [
        'Publish a change',
        'Supervisors use **New procedure** or **Create revision**. Add steps, images, warnings and checks. Enter translations, choose the required reviews and decide if training must be verified again. **Save draft** keeps the previous approval in use. Review each language before signing.',
      ],
    ],
    outcome:
      'The station keeps its approved revision while a draft is under review. Approval makes the new revision available for station use.',
    related: ['setup-procedures', 'use-procedures', 'use-skills'],
  },
  {
    id: 'setup-procedures',
    page: 'procedures',
    title: 'Write an illustrated SOP and send it for review',
    summary:
      'Create a work instruction with a photo and a check. Follow the draft through supervisor sign-off and publication.',
    terms:
      'supervisor make write author add create new SOP standard operating procedure illustrated work instruction step by step photo pictures image upload warning instructions draft revision change submit send review sign off signoff approve publish release station training',
    steps: [
      [
        'Start the instruction',
        'In **Engineering** → **Procedures**, search for the task first. To change an existing SOP, open it and choose **Create revision**. For a new task, a Procedures supervisor chooses **New procedure**. Keep the suggested ID or enter your own before saving. The example uses INS-25 at Bay 4 in English (en). Enter a title. Search for a part to fill a single matching operation and station. Check both. Use the search buttons to choose a different operation, workstation or folder. Administrators maintain common names in **Settings → Workstations**.',
      ],
      [
        'Show the employee what to look for',
        'Give the step a short **Step title**. In **Instruction**, describe one action. For example, line up the two blue marks on the practice fixture. In **Expected result**, say that the marks form one straight line. In **Warning**, explain when to stop, such as when either mark is missing.',
      ],
      [
        'Add a picture and a check',
        'Use **Photo** on that step to choose a JPEG or PNG. Check the preview and write an **Image description** that explains what the picture shows. Under **Required check**, choose **Pass or fail** for this alignment check. Use **Add step** for another action or **Add language** to translate the instruction and warnings.',
      ],
      [
        'Save a numbered revision',
        'Describe the change in **What changed?**. Set **Required supervisor reviews** to match your approval process. Decide whether to **Reassess linked skills after approval**. Choose **Save draft**. Share the ID and draft revision with the reviewers. A previous approval stays current while they review the draft.',
      ],
      [
        'Review and sign',
        'Open the saved revision. Check each step, picture, warning and required check. Select each **Language** and tick its review box after reading it. The **Review note** is optional for approval with a matching service. For corrections, explain what to fix, choose **Return for changes** and save the correction as a new revision. With two required reviews, **Sign first review** leaves publication pending for a different supervisor.',
      ],
      [
        'Publish and verify',
        'The final reviewer chooses **Approve revision**. In the one-review example this publishes revision 1. Look for the message that it is now current. Verify the ID and revision at the station before directing employees to use it.',
      ],
    ],
    outcome:
      'The station code opens the current approved instruction. Employees still check the job revision, perform the steps and record their own results.',
    tip: 'A supervisor signature approves the instruction. **Acknowledge reading** records that an employee read it. **Record checks** saves results for the identified work.',
    related: ['use-procedures', 'overview-procedures', 'use-skills'],
  },
  {
    id: 'use-procedures',
    page: 'procedures',
    title: 'Record a measurement and flag a failed check',
    summary: 'Tie an out-of-range result to the job, operation and exact revision you used.',
    terms:
      'SOP inspect pass fail tolerance measurement exception stop hold failed operation supervisor resolution feedback revision',
    steps: [
      [
        'Verify the instruction',
        'Scan the station code or enter the procedure ID. Choose **Open procedure**. Compare the job revision, operation and part before proceeding. Select your language first.',
      ],
      [
        'Identify the affected work',
        'Enter the job and operation before recording results. Check any serial number. Changing the job, operation or serial clears unsaved observations, feedback and confirmation.',
      ],
      [
        'Enter the observed value',
        'Follow each step. Step 2 in this example permits 12 to 14 mm. Keep the actual reading of 14.2 mm. Under **Explain the failed check**, describe what happened and how you identified the affected work.',
      ],
      [
        'Record the exception',
        'After performing the work, confirm the revision and choose **Record checks and hold**. Stop and notify the station supervisor. The hold applies to this procedure, job and operation.',
      ],
      [
        'Review the hold',
        'A supervisor opens **Activity and holds**, reviews the recorded results and investigates. Enter the resolution and choose **Resolve hold** only when authorized. Refresh the instruction before recording another run.',
      ],
    ],
    outcome:
      'The log keeps the failed reading and original revision with the supervisor’s resolution. This local hold does not block other production systems.',
    tip: 'Use **Submit feedback** for a correction to a step or its photo. **Acknowledge reading** records only that you read the instruction.',
    related: ['setup-procedures', 'overview-procedures', 'use-skills'],
  },
  {
    id: 'overview-skills',
    supervisor: true,
    kind: 'overview',
    page: 'skills',
    title: 'Skills overview',
    summary: 'See which targets a shift meets and find the evidence behind a training gap.',
    terms:
      'tour basics introduction supervisor skills matrix employee coverage level trainer shift certificate re-verify expiry',
    steps: [
      [
        'Limit the view',
        'As a Skills supervisor, open **Skills**. Filter by employee, station, shift or SOP. The count covers the targets on this page. Keep employee details on an authorized screen.',
      ],
      [
        'Read the matrix',
        'Each cell shows achieved level followed by target. Levels run from 0, not demonstrated, to 4, trainer. A dash can mean there is no result in this view. Select the cell to see the specific gap.',
      ],
      [
        'Check the reason',
        'Compare the assessment date, expiry and instruction revisions. **Re-verify** can appear even at the target level if an approved change requires further training.',
      ],
      [
        'Inspect the record',
        'Read **Training history** for the original evidence and who recorded it. Use **Review instruction** to verify the current approved work before assessing the employee again.',
      ],
    ],
    outcome:
      'You can distinguish a missing assessment, a level gap, expired evidence and a revision that needs re-verification.',
    warning:
      'The matrix is advisory. A training record does not grant software access or authorize release of work.',
    related: ['setup-skills', 'use-skills'],
  },
  {
    id: 'setup-skills',
    supervisor: true,
    page: 'skills',
    title: 'Set a skill target for a station and shift',
    summary: 'Assign a required level and link the approved instruction used for assessment.',
    terms:
      'supervisor administrator configure setup employee skill code target independent station shift training due date archive',
    steps: [
      [
        'Check access',
        'Ask the administrator to enable Skills and assign supervisor access. A linked SOP also needs Procedures access. Search for the existing employee and skill before adding a target.',
      ],
      [
        'Identify the assignment',
        'Choose **Set target**. Enter the employee ID and name, station and shift. Use established codes so each assessment stays with the right person.',
      ],
      [
        'Define the requirement',
        'Enter one consistent name per skill ID across shifts and stations. If you see **Check skill name**, compare the original assignments. Correct a mistaken name or archive the incorrect target and use a different ID. Select **Target level**. Level 3 means independent work. Add a target date and approved SOP ID where applicable.',
      ],
      [
        'Confirm the new cell',
        'Choose **Save target**. Clear any filters hiding the new assignment and check for **Not assessed**. Select the cell and use **Edit target** to update or archive the requirement while preserving its history.',
      ],
    ],
    outcome:
      'The matrix shows a target awaiting evidence. Creating a target alone does not establish competence.',
    related: ['overview-skills', 'use-skills'],
  },
  {
    id: 'use-skills',
    supervisor: true,
    page: 'skills',
    title: 'Re-verify a skill after an instruction changes',
    summary: 'Record new evidence against the approved revision and retain the prior assessment.',
    terms:
      'supervisor matrix retraining reverify re-verify original evidence expiry expired assessment certificate course skill level',
    steps: [
      [
        'Open a gap',
        'In **Skills**, select a cell marked **Re-verify**. Compare the last assessment with the revision that requires verification. Review the approved instruction before reassessing.',
      ],
      [
        'Confirm the level',
        'Observe the employee or check the evidence. Choose **Assessed level** and **Evidence type**. Use the actual assessment date. It must be on or after the approval that required re-verification, even if a later edit changed only the wording. Enter an expiry if applicable.',
      ],
      [
        'Preserve the evidence',
        'Enter what was demonstrated, the result and any provider or certificate reference. An optional original JPEG or PNG can be up to 120 KB and 1,600 pixels per side. Add a description of the image.',
      ],
      [
        'Record and check',
        'Verify the evidence against the displayed revision, then choose **Record assessment**. Check the matrix again. Reopen the cell to compare the new evidence with the previous assessment.',
      ],
    ],
    outcome:
      'Current evidence at or above the target clears the gap. The earlier assessment keeps its original revision and evidence.',
    warning:
      'If the instruction or target changed while you were working, reopen the cell and verify the new requirement before saving.',
    related: ['overview-skills', 'setup-skills', 'overview-procedures'],
  },
] as const;

export const leanCaptions = {
  'overview-kanban': [
    'Open Kanban to find the labels and refill signals used at a station.',
    'Find BIN-24 and check the part and both storage positions.',
    'Select the card ID. You can include up to 50 IDs in one print batch.',
    'Preview the batch before sending anything to a printer.',
    'Use the template to choose pull cards, bin labels or both.',
    'Both bins share this request code. The printed ID and version let you check the label by eye.',
    'Print at 100% on Letter paper. A supervisor confirms placement after replacing the old copies.',
  ],
  'setup-kanban': [
    'Open Kanban and check whether this part and bin already have a card.',
    'Choose New card for a new refill signal. For a damaged label, open the existing card instead.',
    'Give this single bin its own card ID, BIN-25.',
    'Check the part and destination. CLIP-25 belongs in bin B3 at Bay 4.',
    'Use EA for both quantities. When 10 remain, request 30 from Stores using Move.',
    'Review the preview and save the card. Saving assigns a version and a scan code.',
    'Open Preview labels on the saved version.',
    'Check the QR code, BIN-25 and version 1 on the matching pull card and bin label.',
    'Print the set or save a PDF. Use Letter paper, portrait at 100%, with headers and footers off.',
    'Replacing just a torn label? On this same card, change Template to Bin labels.',
    'Print the replacement label using the same ID and version. Remove the damaged copy.',
    'Test the code at the bin. Confirm placement only after the current pull card and label are in place.',
  ],
  'use-kanban': [
    'Open Kanban when the bin reaches its trigger quantity.',
    'Scan the code or type the printed ID. Scanning alone opens no request.',
    'Open the card. Check the part, quantity and bin against the label.',
    'Here 20 remain. Request the refill of 40 EA once.',
    'Requested means the refill is open. Inventory and orders are unchanged.',
    'Go back to check what another person sees at the second bin.',
    'Scan the matching label for the other bin.',
    'Open the card again.',
    'The same request number covers both bins. There is no second pull to place.',
    'After arranging supply separately, a supervisor can mark the request reordered.',
    'All 40 EA are in the bin. Leave Amount placed now blank and choose Confirm bin refilled.',
    'Refilled closes this request. Wait until the next trigger before requesting again.',
  ],
  'overview-procedures': [
    'Open Procedures for the approved instructions used at a station.',
    'Choose Verify clip spacing. Match its revision with the job before beginning.',
    'Select your language before entering results. Each translation belongs to this revision.',
    'Use All steps to see the whole sequence and its warnings.',
    'Check the required measurement, units and expected result.',
    'Open Print preview for the full approved instruction.',
    'Check the language and revision on the preview before printing or saving a PDF.',
  ],
  'setup-procedures': [
    'Open Procedures as a supervisor and look for an existing instruction first.',
    'Choose New procedure for a new SOP. Use Create revision to change an existing one.',
    'Give INS-25 a clear title, a station and a source language. This example uses English.',
    'Write the action, warning and expected result. Here the two blue marks should form one line.',
    'Attach a picture to this step and describe the detail the employee should see.',
    'Choose Pass or fail so the employee can record whether the marks line up.',
    'Describe the change and set the required reviews. This example needs one supervisor signature.',
    'Save draft creates a numbered revision for review. It stays private until approved.',
    'Review the saved picture, warning, instruction and expected result for revision 1.',
    'Confirm each language after checking it. Two required reviews need two different supervisors.',
    'The note is optional. Approve revision adds the last signature and publishes this SOP.',
    'Revision 1 is now current. Employees still perform the steps and record checks for their own job.',
  ],
  'use-procedures': [
    'Open Procedures to record the result against the instruction you used.',
    'Scan the station code for INS-10.',
    'Open the current approval and confirm that revision 3 applies to the job.',
    'Identify the job and verify the operation and any serial number before entering results.',
    'Check the part and warning before moving to the measurement.',
    'The observed 14.2 mm is above the 14 mm limit. Record the actual value.',
    'Explain the failure and describe what you set aside for review.',
    'Confirm that you performed the steps on this job using the displayed revision.',
    'Record the failed check and put this operation on hold in Procedures.',
    'Stop and contact the station supervisor. Follow the site procedure for affected work.',
    'The supervisor opens Activity and holds to review the exception.',
    'The hold stays open with the original results until a supervisor records a resolution.',
  ],
  'overview-skills': [
    'Open Skills with supervisor access. Keep this employee information on an authorized screen.',
    'Read each cell as achieved level followed by target level.',
    'Open the Re-verify cell. A matching level can still require another assessment.',
    'The instruction is on revision 3. The last assessment used revision 2.',
    'Training history keeps the evidence originally recorded against revision 2.',
    'Review the current instruction before reassessing this skill.',
  ],
  'setup-skills': [
    'As a Skills supervisor, look for an existing assignment before adding one.',
    'Choose Set target to define a new requirement.',
    'Use the employee code that will identify later assessments.',
    'Check the employee name. This example uses a practice record.',
    'Enter the station where the skill is required.',
    'Assign the shift for this target.',
    'Enter the skill code used by your team.',
    'Give the skill a name the next supervisor will recognize.',
    'Check the target level. Level 3 means independent work.',
    'Link the approved instruction so a training change can flag this skill for review.',
    'Save the target after checking the employee and assignment.',
    'Not assessed means the new requirement still needs evidence.',
  ],
  'use-skills': [
    'Open Skills after verifying the employee’s work against the revised instruction.',
    'Choose the Re-verify cell for the employee and skill.',
    'Check the demonstrated level, evidence type, assessment date and any expiry.',
    'Describe the work you observed and the result on the current revision.',
    'Verify that the evidence applies to INS-10 revision 3.',
    'Record the assessment to preserve it alongside the earlier evidence.',
    'The matrix now shows that the current assessment meets the target.',
    'Open the updated cell to check both assessments.',
    'The original evidence for revision 2 is still in Training history.',
  ],
} as const satisfies Record<(typeof leanLessons)[number]['id'], readonly string[]>;
