export const dispatchLessons = [
  {
    id: 'overview-dispatch',
    page: 'dispatch',
    kind: 'overview',
    title: 'My Work overview',
    summary: 'Find the released job behind a traveler and check what the crew can start.',
    terms:
      'tour introduction shop floor sign in employee queue job card paper reprint work order QR code traveler scan lookup',
    steps: [
      [
        'Start with your name',
        'Open **My Work** in Production. Check your name at the top, especially at a shared station. **Assigned to me** shows your jobs. A supervisor can also choose **All workers**.',
      ],
      [
        'Find the job',
        'Choose its WO number in the queue. With paper in hand, scan or type the **Traveler ID** and press Enter. A printout can be an older copy. Use **Refresh** to check the current version.',
      ],
      [
        'Read the operation',
        'Match the assembly, revision, quantity and required date. Find your work center and instruction. **After** lists operations that must finish first.',
      ],
      [
        'Check the materials',
        'Expand **Released BOM and routing** to see the component quantities captured for this build. The work center can still need a separate material issue.',
      ],
      [
        'Take a paper copy if needed',
        'Choose **Print traveler** for a copy of the verified job. If a newer version appears, review it before printing. A Work Order PDF by itself can still be a preparation.',
      ],
    ],
    outcome: 'You can identify the current job and its instructions before starting a clock.',
    warning:
      'A scan opens a job you have access to. Printing and scanning never release, start or finish work.',
    related: ['use-dispatch', 'release-dispatch', 'review-dispatch'],
  },
  {
    id: 'use-dispatch',
    page: 'dispatch',
    title: 'Start, pause and finish an assigned operation',
    summary:
      'Record five good pieces, pause for a break and finish the last three without counting the first five again.',
    terms:
      'clock in clock out labor time pause resume quantities block blocked stop shift break partial production scrap rework good units unfinished',
    steps: [
      [
        'Open your assignment',
        'In **My Work**, choose the WO number. Check the instructions, station and required quantity. If another clock is running, return to that job and pause it first.',
      ],
      [
        'Start your own clock',
        'Choose the labor type and select **Start operation**. The service records your identity and start time. Each person on a shared operation starts their own clock.',
      ],
      [
        'Save only new pieces',
        'Enter **5** in **Good** and choose **Record quantities**. On a job for eight, **Still needed** now shows three. Explain any scrap or rework. With one scrap, two are still in process and a supervisor must decide on the replacement.',
      ],
      [
        'Pause or report a block',
        'Enter a reason and choose **Pause my clock** for a personal break. **Block operation** stops the whole crew. Neither action saves unsent quantities. Choose **Resume operation** when ready and explain how a block was resolved.',
      ],
      [
        'Finish the operation',
        'In the example without scrap, enter only the final **3** in **Good** and choose **Finish operation**. If you already recorded all eight, leave the new counts at zero. Other workers on this operation must pause first.',
      ],
    ],
    outcome:
      'The next dependent operation can start. After the final operation the job awaits supervisor approval.',
    warning:
      'Signing out leaves your clock running. Pause before you leave. If a save is uncertain, choose **Check receipt** before entering more work.',
    related: ['overview-dispatch', 'review-dispatch'],
  },
  {
    id: 'release-dispatch',
    page: 'dispatch',
    title: 'Release a production job to a work center',
    summary:
      'As a supervisor, check demand and materials, then give a named employee an operation and instructions.',
    terms:
      'supervisor assign worker new release production demand routing dispatch queue station job build date effective revision BOM dependencies operation',
    steps: [
      [
        'Choose the demand',
        'In **My Work**, select **New release**. Choose the open sales line and check its quantity. For work outside a sales order, use **Separate build** and enter a unique reference.',
      ],
      [
        'Review the captured build',
        'Enter **Build date for BOM** and check **Required date**. Select **Review BOM**. Compare the effective components, units, revision and previously released quantity with the request. Stop if the design is unclear.',
      ],
      [
        'Set the routing',
        'Give each operation a name and work center. Select employees who can do the work. If a person is missing, check their account and My Work access. Add instructions or attach the exact BOM items.',
      ],
      [
        'Check the order of work',
        'Use **Add operation** for another step. Select earlier steps under **Must finish first**. Steps without dependencies may run in parallel.',
      ],
      [
        'Release once',
        'Check the quantity and crew, then select **Release to workers**. Keep the WO number. Use **All workers** to find a job assigned to someone else.',
      ],
    ],
    outcome:
      'The crew sees the released work. The job keeps its demand, material requirements, instructions and routing revision.',
    tip: 'From Generated PDFs, **Check in My Work** opens an existing link or a preparation. A new link needs your own matching packet and build date.',
    related: ['overview-dispatch', 'use-dispatch', 'review-dispatch'],
  },
  {
    id: 'review-dispatch',
    page: 'dispatch',
    title: 'Review a labor correction and approve a finished job',
    summary:
      'Compare an original 30-minute clock interval with a 20-minute correction. Check total labor before approval.',
    terms:
      'supervisor history correct time mistake decision reason correction request actual seconds labor approval elapsed active waiting audit',
    steps: [
      [
        'Request the change',
        'In **Labor sessions and history**, choose **Correct time** or **Correct quantities** beside the entry. Supply actual seconds within that clock interval, or replacement counts for that entry alone. Explain why and choose **Request correction**.',
      ],
      [
        'Find the original',
        'A different supervisor opens **All workers** and selects the job. Read the request, then expand **Labor sessions and history**. Match the entry number, worker and original times.',
      ],
      [
        'Record the decision',
        'Verify the reason and enter a **Decision reason**. Choose **Accept correction** or **Reject correction**. The requester can withdraw a mistaken request. All decisions stay in history.',
      ],
      [
        'Check the result',
        'Compare **Total labor** with **Elapsed**. Two people working together for one hour contribute two labor hours and one active hour. Accepting a change clears prior approval. A lower count may reopen an operation.',
      ],
      [
        'Approve completion',
        'Once every step is finished, check the counts and select **Approve completion**. Use **Show** and **Approved** to find the job later. Inventory receipts are separate.',
      ],
    ],
    outcome:
      'The job retains the original entries and decision. Approved production time ends when the final operation finished.',
    related: ['use-dispatch', 'release-dispatch'],
  },
] as const;

export const dispatchCaptions = {
  'overview-dispatch': [
    'Open My Work in Production. Check the name above the queue on a shared station.',
    'Scan or type the WO number from the traveler. You can also choose a job in your queue.',
    'Open the job. A lookup never starts a clock.',
    'Match the assembly, revision, quantity and required date to the traveler.',
    'Check your station and read the instruction before starting.',
    'Open Released BOM and routing to see what the supervisor released.',
    'Eight assemblies need sixteen brackets. The requirement stays with this job.',
    'Print traveler checks the version again. A copy never creates extra work.',
  ],
  'use-dispatch': [
    'Open My Work under your own sign-in.',
    'Choose the released job for eight assemblies.',
    'Read the instruction, choose the labor type and start your clock.',
    'Five assemblies are ready. Enter five in Good.',
    'Record quantities to save the partial count and keep working.',
    'Three good assemblies are still needed.',
    'Save your counts first, then enter a reason for your break.',
    'Pause my clock stops only your time. Block operation would stop the whole crew.',
    'When you return, resume your own clock.',
    'Enter just the last three. The first five are already recorded.',
    'Finish operation saves these three and closes your clock.',
    'All eight are complete. A supervisor can now check the job and approve it.',
  ],
  'release-dispatch': [
    'Open My Work with supervisor access.',
    'Choose New release to assign work to the shop.',
    'Select the open sales line for eight bracket assemblies.',
    'Enter the build date. Check the required date from the sales line.',
    'Review the BOM that applies on this build date.',
    'Check the total component requirement and stock unit before assigning work.',
    'Enter the station where the operation will run.',
    'Choose the employee who will receive the operation.',
    'Put the inspection reminder on this step so it reaches the right station.',
    'Check the routing and quantity. Release to workers creates the job.',
    'Keep the WO number. The crew can now open this job in My Work.',
  ],
  'review-dispatch': [
    'Open My Work as the supervisor reviewing a correction.',
    'Choose All workers to find the request from another employee.',
    'Open the job marked for correction review.',
    'Read the reason and proposed time for entry three.',
    'Open Labor sessions and history to check the original entry.',
    'The original interval is thirty minutes. Verify the reported ten-minute break.',
    'Write down how you verified the correction.',
    'Accept the change. The original entry and decision stay in history.',
    'The corrected labor is twenty minutes. Elapsed production time still includes the break.',
    'After reviewing the finished quantity, approve completion.',
    'The job is approved. Stock receipts remain a separate step.',
  ],
} as const satisfies Record<(typeof dispatchLessons)[number]['id'], readonly string[]>;
