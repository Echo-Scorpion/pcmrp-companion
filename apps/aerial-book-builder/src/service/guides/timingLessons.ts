// The written lessons stand alone if recordings have not been installed.
export const timingLessons = [
  {
    id: 'overview-lead-times',
    kind: 'overview',
    page: 'lead-times',
    title: 'Lead Times overview',
    summary:
      'Find out how long purchased parts took to reach usable stock and how long released builds took to finish.',
    terms:
      'lead times introduction tour walkthrough getting started purchasing supplier production jobs observed delivery',
    steps: [
      [
        'Find a part',
        'Choose **Purchasing → Lead Times**. On **Purchased parts**, look for the supplier, destination, stock unit and lot size that match your order. Select the part number.',
      ],
      [
        'Compare the three values',
        '**Suggested** comes from completed observations. **Inventory lead** is the configured planning value. **Scenario value** is the last value a supervisor published for comparisons. A dash means there is no verified value to show.',
      ],
      [
        'Check older receipts',
        'Open **pc/MRP history** for recorded order and receipt dates. The last receipt alone cannot prove when inspection ended. Read **Why excluded** before using those dates.',
      ],
      [
        'Check production separately',
        'Open **Builds** to see jobs grouped by part, revision, unit and lot size. You need My Work supervisor access to see this history.',
      ],
    ],
    outcome:
      'You can trace an estimate back to the right orders or jobs. Opening the page leaves every planning value unchanged.',
    tip: 'Use **Refresh** after another employee records a receipt, clears a hold or completes a job.',
    related: ['use-lead-times', 'build-lead-times', 'publish-lead-times'],
  },
  {
    id: 'use-lead-times',
    page: 'lead-times',
    title: 'Trace a blanket release from issue to usable stock',
    summary:
      'Check first availability, inspection, supplier promises and returned quantities before using a suggested lead time.',
    terms:
      'purchase order PO opened individual blanket release split partial hold accepted inspection cleared returned closed short supplier late on time weighted average outlier',
    steps: [
      [
        'Look up the release',
        'In **Lead Times → Purchased parts**, enter a PO number, supplier or part. Select the part in the matching group. A search finds the group. The calculation still uses its entire history.',
      ],
      [
        'Check the start',
        'Read **Start** on the order row. A blanket release starts on its individual issue date. In the example, 10 pieces were released on March 1. The agreement may have been open for months.',
      ],
      [
        'Separate arrival from availability',
        'Six pieces were usable on March 5. Two more were usable on March 9. All 10 had arrived by then, but the final two cleared inspection on March 11. That gives 4 days to first usable, 8 to full arrival and 10 to full usable. The release contributes one sample.',
      ],
      [
        'Check what was promised',
        '**Arrival vs promise** compares full physical receipt with the first promise and the one in effect at receipt. March 9 misses the first promise of March 7 and meets the revised promise of March 9. Rescheduling a remaining line leaves this delivery score unchanged. Missing promises are unscored.',
      ],
      [
        'Investigate excluded lines',
        'Check **Stock quantity** and **Estimate input**. A return can leave 8 usable and 2 returned with 0 due. The two pieces are still short of the target. The order cannot supply a full usable date.',
      ],
      [
        'Check the weights',
        'Read the days and multiplier in **Estimate input**. From oldest to newest, 6, 9 and 10 days with weights 1, 2 and 3 give 54 divided by 6, or 9 days. Completions on the same date share a weight.',
      ],
    ],
    outcome:
      'You can explain the suggestion using the original dates and quantities, including why split receipts count once.',
    tip: 'Open **How Lead Times calculates an estimate** for the outlier rule. Below five samples the screen warns about uncertainty. At five or more, compare raw and limited values with the original times.',
    related: ['publish-lead-times', 'overview-lead-times'],
  },
  {
    id: 'publish-lead-times',
    page: 'lead-times',
    title: 'Publish or withdraw a lead time for scenarios',
    summary:
      'Supervisors can approve one observed value for scenario comparisons and keep the reason for the next reviewer.',
    terms:
      'approve supervisor suggested published replace scenario value inventory override withdraw undo history evidence changed lost reply retry conflict',
    steps: [
      [
        'Review the whole group',
        'Open **Lead Times**, then select a part. Compare the suggestion with **Inventory lead**, sample size, range, excluded records and the current **Scenario value**. If the history is too thin, leave the value unpublished.',
      ],
      [
        'Check the scope',
        'Read **Scenario review**. A purchase value applies to every lot and destination for that supplier and part. A build value applies across that part’s revisions and lot sizes. A replacement affects the entire scope.',
      ],
      [
        'Publish with a reason',
        'If you supervise Lead Times, enter a **Review reason** explaining the evidence. Check the number of days on the publish button before choosing it. Wait for the confirmation.',
      ],
      [
        'Verify the decision',
        'Open **Review history**. Check the reviewer, revision, scope and reason. New evidence can change the suggestion while the previous publication remains in effect.',
      ],
      [
        'Withdraw when appropriate',
        'Return to the published group, explain the decision in **Review reason** and choose **Withdraw scenario value**. Check that the scenario value is unpublished. The earlier decision stays in history.',
      ],
    ],
    outcome:
      'A scenario can use the reviewed value. Inventory and MRP keep their existing lead times.',
    warning:
      'If the records changed, refresh and review them again. After a lost reply, check history or retry the same decision.',
    related: ['use-lead-times', 'build-lead-times'],
  },
  {
    id: 'build-lead-times',
    page: 'lead-times',
    title: 'Read build times and check an unfinished job',
    summary:
      'Distinguish a job with no completion yet from a completed job that took zero calendar days.',
    terms:
      'build duration production work order job release completed CT Central plant day UTC elapsed active employee hours My Work late due overdue open no production sample yet first unit waiting labor revision',
    steps: [
      [
        'Open the job history',
        'Choose **Lead Times → Builds**. Search by part, revision or job. This view requires My Work supervisor access in addition to Purchasing and Lead Times.',
      ],
      [
        'Check an open job',
        'Select its part. An open job shows the release, quantity and required date. With no approved completions in this group, there is no suggested lead time. A job released and finished on the same Central date counts as zero days.',
      ],
      [
        'Read a completed job',
        'Choose **Back to builds**, then select the part and revision you need. Compare **Released CT**, **Completed CT** and **Elapsed**. From April 1 at 9 am to April 3 at 3 pm Central time, two calendar days and 54 hours elapsed.',
      ],
      [
        'Compare active time with employee labor',
        'Elapsed time includes waiting. Two people working together for one hour contribute one active hour and two hours of employee labor. An unavailable time means the job history lacks that measure.',
      ],
      [
        'Check the required date',
        'Read **Required** to see whether the job finished by the end of the required date in Central time. Compare the lot size, completed samples and range before relying on the estimate.',
      ],
    ],
    outcome:
      'You can distinguish open work, actual elapsed time and whether a build met its required date.',
    warning:
      'Open jobs show time at the last update. Completion measures the whole job. The first individual unit’s availability is unknown.',
    related: ['overview-lead-times', 'publish-lead-times'],
  },
] as const;

export const timingCaptions = {
  'overview-lead-times': [
    'Open Lead Times in Purchasing to compare purchases and builds.',
    'Choose a part in the supplier, destination and lot size you need.',
    'Compare the suggestion, current Inventory lead and any scenario value. Check sample size and exclusions.',
    'Open pc/MRP history for older purchase lines.',
    'A last receipt alone cannot prove when stock became usable. The reason stays visible.',
    'My Work supervisors can open Builds to check production history.',
    'Build groups separate revisions and lot sizes. Open a part to see the jobs behind its estimate.',
  ],
  'use-lead-times': [
    'Start in Lead Times under Purchasing.',
    'Search for the individual release by PO number.',
    'Open the matching part. Its group keeps all comparable orders, even when you searched for one.',
    'The March 1 release starts this clock. The blanket agreement can be much older.',
    'All ten pieces arrived in eight days. The interval from draft opening includes time before issue.',
    'The first pieces were usable in four days. Inspection cleared the full quantity on day ten.',
    'The March 9 arrival met the revised promise and missed the original March 7 promise.',
    'Two pieces were returned on another order. Zero are due, but it is still two short of usable stock.',
    'The March release counts once. Its ten days get weight three as the newest completion.',
    'The weighted result is nine days. Three completed samples still leave uncertainty.',
  ],
  'publish-lead-times': [
    'Open Lead Times with supervisor access.',
    'Choose the group whose dates and quantities you reviewed.',
    'Check which lots and destinations will share this scenario value.',
    'Explain the evidence that supports this decision.',
    'Check the suggested number of days, then publish for scenarios.',
    'The confirmation explains that Inventory and MRP are unchanged.',
    'Open Review history to verify the decision.',
    'The entry retains who reviewed it, when, the sample size and the reason.',
    'To remove the value, explain why it no longer fits.',
    'Withdraw the value from the group that supplied it.',
    'The scenario value is withdrawn. Both decisions remain in review history.',
  ],
  'build-lead-times': [
    'Open Lead Times under Purchasing.',
    'Choose Builds to see jobs by part, revision and lot size.',
    'Open the part with an overdue job.',
    'An unfinished job stays visible. This group has no completed sample yet.',
    'Return to the list to compare a completed build.',
    'Choose the completed group for FAB-002.',
    '54 hours elapsed across two plant days. Two employees worked together for one hour, adding two hours of labor.',
    'Compare the completion with the required date. This job finished on time.',
  ],
} as const satisfies Record<(typeof timingLessons)[number]['id'], readonly string[]>;
