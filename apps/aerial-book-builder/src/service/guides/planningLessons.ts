export const planningLessons = [
  {
    id: 'overview-planning',
    kind: 'overview',
    page: 'planning',
    title: 'Planning overview',
    summary:
      'See why a frame can be late even when every part is covered, then trace the delay to a receipt.',
    terms:
      'tour introduction beginner production schedule why late bottleneck order due date shortage material safety stock',
    steps: [
      [
        'Open Production → Planning',
        'Check the planning day and the last successful source check. If the page is missing, ask your administrator about the Planning pilot.',
      ],
      [
        'Choose the work',
        'Find an order, a shelf target or negative stock under **Demand**. Pilot sales and released jobs depend on your access. Select a released job on its own.',
      ],
      [
        'Run comparison',
        'Our order needs eight frames. Ten are on hand and five stay on the shelf as safety stock. The other five cover part of this order, so the shop needs to make three.',
      ],
      [
        'Read the dates',
        '**Latest start** works back from the requirement. **Forward finish** uses material availability and working days. **Finite finish** adds the work center limits. Unknown means a date still needs evidence.',
      ],
      [
        'Follow the delay',
        'Choose **Waiting on** to open the component. Six seals cover the quantity, but the job needs them Tuesday and the order arrives Friday. Check the receipt before requesting another purchase.',
      ],
    ],
    outcome: 'You can identify the component, order and date that hold up a job.',
    warning:
      'Planning comparisons leave live inventory, purchase orders and work orders unchanged.',
    related: ['use-planning', 'receipt-planning', 'save-planning'],
  },
  {
    id: 'use-planning',
    page: 'planning',
    title: 'Compare a job with work center capacity',
    summary:
      'Test working days, closed dates and parallel jobs against the required date. Find the operation that keeps the job waiting.',
    terms:
      'finite scheduling backward forward capacity load calendar holiday shutdown weekends workstation queue dependencies lead times approved observation',
    steps: [
      [
        'Select demand',
        'Use **Find** to narrow the list. Choose up to 12 demands to share capacity or one released job. Leave the dates blank to use the planning day and the original requirement.',
      ],
      [
        'Compare the first run',
        'Choose **Run comparison**. Read **Material & jobs** to check the lead source. Use **Lead time** to try an approved observation or a scenario override. A test date affects only the first selection.',
      ],
      [
        'Check which leads you can use',
        'Approved observations need Purchasing and Lead Times access. Make leads also need Dispatch supervision. The same checks apply when reopening a scenario that shows an observation.',
      ],
      [
        'Set a calendar',
        'Open **Work centers**. Enter the center name, owner and number of jobs that can run together each day. Mark the working days. Use **Add closure** for a holiday.',
      ],
      [
        'Assign the jobs',
        'Keep **Assign all unassigned jobs** checked for this one-bench example. Choose **Add work center**. For several centers, check each part’s assignment. Use **Add link** for a dependency beyond the component tree.',
      ],
      [
        'Run again',
        'Choose **Run comparison**. Inspect **Daily capacity** and the slot dates. One job occupies a slot on each working day. Check waiting time for a closed day, another selected job or an earlier firm booking.',
      ],
      [
        'Read the result',
        'With the seals arriving Friday and a two-day operation, the bench finishes Monday. **Releases** lists proposed starts and buys. Open a part to see the order and material behind it.',
      ],
      [
        'Check a mixed supply date',
        'If the shop builds some units and receives the rest, check both deadlines. For Thursday assembly, the shop must finish by Wednesday. A Thursday receipt can still arrive on time.',
      ],
    ],
    outcome: 'You can explain the finish date and tell whether a different calendar would help.',
    tip: 'Reuse a center’s name across scenarios so its earlier firm bookings count. Capacity covers the selected work and firm pilot bookings.',
    related: ['receipt-planning', 'save-planning'],
  },
  {
    id: 'receipt-planning',
    page: 'planning',
    title: 'Test an earlier receipt for a build',
    summary:
      'Compare an earlier shipment or smaller open balance with the captured allocation across builds.',
    terms:
      'expedite late seals supplier PO allocation reschedule resize proposal move four split keep balance demand peg competing builds',
    steps: [
      [
        'Find the late material',
        'Select the order and run the comparison. Follow **Waiting on** to the component. Check the open units, allocated quantity and any reservation for a particular order.',
      ],
      [
        'Stage a receipt',
        'With Purchasing access, open **Test receipt** on an eligible line. Enter the quantity and date. In the example, use all six seals on Monday, January 4. Choose **Stage receipt**.',
      ],
      [
        'Compare the effect',
        'Choose **Run comparison** again. The frame can now finish Tuesday on the forward calendar. Without an assigned work center the finite date stays unknown.',
      ],
      [
        'Check competing builds',
        'Open **Changes**. Compare each affected demand’s original and proposed receipt, stock allocation and shortage. If another build loses coverage, review that tradeoff with the buyer.',
      ],
    ],
    outcome:
      'You can show which delivery would help before asking a buyer to contact the supplier.',
    warning:
      'A staged receipt is a proposal. The original order and reservations stay in place. The buyer must verify any real change.',
    tip: 'To bring four of eight units forward, enter four and keep the balance checked. Clear it only to test reducing the outstanding total to four.',
    related: ['use-planning', 'save-planning', 'delivery-risk'],
  },
  {
    id: 'save-planning',
    page: 'planning',
    title: 'Save a planning scenario for review',
    summary:
      'Keep a comparison, reopen its decision history and check what a supervisor can approve.',
    terms:
      'audit draft saved scenarios edit revision history reason sign off supervisor stale inputs firm withdraw reservation restricted booking disabled source pilot commitment',
    steps: [
      [
        'Start with a comparison',
        'Choose demand and run the comparison. After any edits, run it again so the dates reflect your changes.',
      ],
      [
        'Explain the proposal',
        'Open **Review & history**. Give the scenario a name and enter a reason. Choose **Save draft**. A draft can retain a missing date or work center for follow-up.',
      ],
      [
        'Check the revision',
        'Open **Saved scenarios**, select the name and check **Decision history** for the actor, reason and time. Open an earlier revision to inspect it or use **Save a copy** for an alternative.',
      ],
      [
        'Resolve review checks',
        'Refresh changed inputs, run the comparison again and choose **Save new revision**. A Planning supervisor can mark the latest draft reviewed after a successful source check and resolution of the listed blockers.',
      ],
      [
        'Check booking authority',
        'Only a feasible single pilot sale or job can reserve center days. Firming needs supervision for that source and purchase approval for a proposed buy. A Planning supervisor can withdraw a firm schedule to free its days.',
      ],
      [
        'Release a restricted booking',
        'If a linked system becomes unavailable, a Planning supervisor can expand **Restricted booking** under **Saved scenarios**. Match the full Planning reference and revision, enter the reason, confirm the match and choose **Withdraw booking**.',
      ],
    ],
    outcome: 'You can recover the exact inputs behind a decision and see what still needs review.',
    warning:
      'Firming reserves private pilot capacity. A customer promise, supplier order or dispatch still requires its own authorized workflow.',
    related: ['overview-planning', 'use-planning'],
  },
] as const;

export const planningCaptions = {
  'overview-planning': [
    'Open Planning under Production to investigate a due date.',
    'Choose order 100 for eight frames. This example uses a private comparison.',
    'Run the comparison to trace stock and open purchases.',
    'Five shelf units can cover the order. The shop needs to make three frames.',
    'Latest start is Tuesday. Forward finish is next Monday. No center has been assigned yet.',
    'Follow Waiting on to the seal that holds up the frame.',
    'The PO covers all six seals. Friday’s delivery misses Tuesday’s need by three days.',
  ],
  'use-planning': [
    'Open Planning to test the shop calendar.',
    'Select the frame order due Wednesday, January 6.',
    'Run the first comparison before setting capacity.',
    'Open Work centers to explain the unknown finite date.',
    'Use the same bench name in each scenario to account for shared bookings.',
    'Identify the team responsible for this center.',
    'Add a weekday bench with one slot per day. Assign unassigned jobs to it.',
    'Run the comparison again to book the proposed days in this scenario.',
    'Friday’s receipt starts a two-day job. The weekend moves the finish to Monday, January 11.',
    'Check Daily capacity to see Friday’s slot. Next week shows the remaining day.',
    'Move to the next week.',
    'The second slot falls on Monday. The available bench still misses the due date.',
  ],
  'receipt-planning': [
    'Open Planning to try a different delivery date.',
    'Choose the order that needs the seals.',
    'Run the comparison with the captured receipt.',
    'Open the component holding up this frame.',
    'Expand Test receipt on the eligible purchase line.',
    'Keep all six units and try Monday, January 4.',
    'Stage this receipt in the scenario. The purchase order stays unchanged.',
    'Run the comparison again with the proposed arrival.',
    'Forward finish moves to Tuesday, ahead of the Wednesday requirement.',
    'Open Changes to check which allocations moved.',
    'These six seals now arrive on January 4 instead of January 8. Check every affected build before asking the buyer.',
  ],
  'save-planning': [
    'Open Planning to keep a comparison for the next shift.',
    'Select order 100.',
    'Run the comparison before saving it.',
    'Open Review & history. A draft can keep an unresolved work center for follow-up.',
    'Give the scenario a name your team will recognize.',
    'Explain what the next planner needs to verify.',
    'Save the draft. This creates a revision without booking any capacity.',
    'Check the first revision and its reason.',
    'Open Saved scenarios.',
    'Reopen this draft by name.',
    'Decision history keeps the original explanation with the saved comparison.',
  ],
} as const satisfies Record<(typeof planningLessons)[number]['id'], readonly string[]>;
