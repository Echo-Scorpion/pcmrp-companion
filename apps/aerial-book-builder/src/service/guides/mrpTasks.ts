import type { Guide } from './guide';

export const mrpTasks = [
  {
    id: 'mrp-task-priority',
    page: 'shortages',
    title: 'Prioritize a shortage and assign the next check',
    summary:
      'Find the latest day to start work, leave Purchasing a follow-up and see why the shortage changed after refresh.',
    terms:
      'MR1 MR2 SH2 urgent parts past start lead time cutoff changed since review compare plans handoff shift note who owns it team follow-ups',
    steps: [
      [
        'Find the part that needs attention first',
        'In **Shortages** or **Purchasing MRP**, choose **Sort by latest start**. Enter a **Start by** date to narrow the list. For a need on December 28 with a ten-day lead, start by December 18. Check undated work separately. It stays visible even with a cutoff.',
      ],
      [
        'Save a comparison point',
        'Open **Plan review**. Check the date and policy before choosing **Mark plan reviewed**. This replaces your previous comparison with all current shortages and delivery risks, including parts outside your filter.',
      ],
      [
        'Tell the next shift what to check',
        'Open the part and check **Demand and supply** for the right order, quantity and need date. Choose the **Responsible role** and **Next step**. Set **Next check (local)** to a future time, add a short **Shift note** and choose **Save follow-up**.',
      ],
      [
        'Review the change on either board',
        'Close the review and choose **Refresh Inventory** when new information is available. In **Plan review**, use **Changed since review** for differences or **Team follow-ups** for shared work. Open the part and compare the amounts and the reason for the change.',
      ],
      [
        'Decide whether to keep the check open',
        'Here the gap fell from 7 EA to 3.5 EA because order demand fell. Check the remaining need before updating the follow-up. Use **Resolve follow-up** only when the team has finished the task.',
      ],
    ],
    outcome:
      'Both boards show the same team follow-up. Each person keeps their own plan comparison.',
    warning:
      'Saving a follow-up does not contact a supplier. If the reference changed, check the current order before assigning work again.',
    related: ['plan-list', 'route-shortage', 'mrp-task-arrival'],
  },
  {
    id: 'mrp-task-minimums',
    page: 'mrp',
    title: 'Compare supplier pack sizes and quoted minimums',
    summary:
      'Check whether one box covers the shortage and meets each supplier’s minimum before asking for an order.',
    terms:
      'MR3 MOQ minimum order quantity pack conversion supplier terms quote request price break preferred vendor saved here below minimum expired declined award blocked',
    steps: [
      [
        'Read the planned purchase',
        'In **Purchasing MRP**, open **Suppliers** for the short part. In this example the shortage is 7 EA. One box brings in 12 EA. Use that one-box purchase when comparing replies.',
      ],
      [
        'Compare the catalog terms',
        'Review the selected supplier, then expand **Compare other suppliers**. A price break tells you when a price applies. A supplier can still require a larger minimum. **Saved here** identifies the choice on this computer.',
      ],
      [
        'Open the right request',
        'Choose **Check quoted minimums** and select the request for this part. Verify the quantity, specification and date. If the request has no link to this plan, confirm that it still applies before relying on it.',
      ],
      [
        'Check the units before comparing the minimum',
        'First Supply requires two boxes of 12 EA, so one box falls short. Second Supply accepts one box of 12 EA. Third Supply quoted ten per pack. Confirm the conversion before comparing that offer.',
      ],
      [
        'Check whether the offer can be used',
        'A changed specification can block an award. A decline means the supplier has already answered. Check expiry and agreement terms before acting on **Meets minimum**.',
      ],
    ],
    outcome:
      'You can identify a matching pack and the replies that need clarification. Comparing offers leaves the plan and saved choice unchanged.',
    related: ['supplier-terms', 'quote-replies', 'quote-award'],
  },
  {
    id: 'mrp-task-arrival',
    page: 'purchase-orders',
    title: 'See which build a PO covers and try an earlier delivery',
    summary:
      'Trace a split PO to a sales order, check MRP Date Lock and preview how many units would still arrive late.',
    terms:
      'MR4 SH1 PO16 allocation pegging affected builds late supply delivery risks no shortage shortage covered date lock reschedule move quantity simulation what if expedite split arrival',
    steps: [
      [
        'Choose the exact arrival',
        'In **Purchase orders**, open **Buyer report** and find the PO and line. A split line has a **Builds** button for each accepted arrival. Here 2 of 12 EA have arrived. The remaining 10 EA are split into 6 EA and 4 EA. Open the 6 EA arrival.',
      ],
      [
        'Trace the quantity to an order',
        'Check the expected date and **MRP Date Lock**. pc/MRP may restrict this line for earlier needs. Companion counts its open quantity. SO 101 needs 10 EA for FRAME on October 20. The selected arrival supplies 6 EA on October 23.',
      ],
      [
        'Read the whole need',
        '**All supply** combines the allocations for this need. The quantity is covered, yet all 10 EA arrive late. You can also reach **Builds** from **Delivery risks** and **Why this quantity?** on a planning board.',
      ],
      [
        'Try moving just the six',
        'Choose **Use 6 EA by 2026-10-20**. Check **Move quantity** and **To date**, then choose **Preview change**. Keep **New open quantity** at 6 EA for this arrival. To test a quantity change, enter only the revised open balance in stock units.',
      ],
      [
        'Check the remaining risk',
        'Compare **Current** and **Proposed** for every affected need. Here 4 EA would still be late. Close the preview and check the separate October 25 arrival before asking the supplier what can move.',
      ],
    ],
    outcome: 'You know which order would benefit and how many units would still arrive late.',
    warning:
      'A preview leaves the PO, receipts and supplier commitments unchanged. Confirm any proposed date with the supplier.',
    related: ['delivery-risk', 'split-promise', 'buyer-report', 'mrp-task-priority'],
  },
  {
    id: 'mrp-task-promises',
    page: 'purchase-orders',
    title: 'Check delivery against first and revised supplier promises',
    summary:
      'Find a supplier who met a revised date, trace the original miss and check which lines were left out of the score.',
    terms:
      'PO17 supplier delivery performance on time late vendor scorecard first latest promised date changed dates excluded lines missing commitment small sample',
    steps: [
      [
        'Open the promise report',
        'From **Purchase orders**, open **Buyer report**, **Supplier delivery**, then **Supplier promises**. Check the part and supplier scope. This report uses recorded commitments on Companion orders. Requested dates stay on the previous report.',
      ],
      [
        'Compare the same completed lines',
        'Read **First promise** and **Latest promise** together. Sample supply met one of two original dates and both latest dates. The small sample calls for a line check before drawing conclusions about the supplier.',
      ],
      [
        'Trace a date change',
        'Select the number under **Date changed**. Check the PO, part, confirmation references and completion date. SEAL was promised for October 18, revised to October 20 and completed on October 20. That missed the first date and met the latest one.',
      ],
      [
        'Check the exclusions',
        'Choose **Back to supplier scores**, then the number under **Excluded**. PIN has no recorded commitment. A missing promise counts toward neither rate. Check the reason on each excluded line before following up.',
      ],
    ],
    outcome:
      'You can explain why the rates differ and identify the specific lines to discuss with the supplier.',
    tip: 'For a split commitment, compare completion of the whole line with the last promised portion.',
    related: ['supplier-delivery', 'split-promise', 'mrp-task-arrival'],
  },
] as const satisfies readonly Guide[];

export const mrpTasksCaptions = {
  'mrp-task-priority': [
    'In Shortages, sort by latest start to see which work needs attention first.',
    'Set a cutoff of December 18. The later part drops out. Undated work stays visible.',
    'The order needs this part on December 28. A ten-day lead puts the latest start on December 18.',
    'Open Plan review to compare changes and share work between shifts.',
    'Mark plan reviewed saves both parts for your comparison, including the one outside the filter.',
    'Open MRP-0001 to check the seven units still short.',
    'Match the need date and quantity to the right order before assigning the follow-up.',
    'Purchasing will check the revised date. Choose the role responsible for the next step.',
    'Set a future date and time for the next check in local time.',
    'Leave a short note so the next shift knows exactly what to ask.',
    'Save the follow-up. Both boards can see it, and no message goes to the supplier.',
    'Close the review. The team task stays open.',
    'Refresh Inventory when new order information is available.',
    'Switch to Purchasing MRP to see the same follow-up from the buyer’s side.',
    'Open Plan review again. Keep the earlier comparison until you finish checking the changes.',
    'Choose Team follow-ups to find work left for the next shift.',
    'Open the part to compare the reviewed and current amounts.',
    'Order demand fell by 3.5 EA. No extra receipt was needed to explain the change.',
    'The shortage fell from 7 to 3.5 EA. Keep the check open until the remaining need is settled.',
  ],
  'mrp-task-minimums': [
    'Open Suppliers for the short part in Purchasing MRP.',
    'Seven units are short. The plan calls for one box of 12 EA.',
    'Compare other suppliers. A price break tells you when a price applies.',
    'Check the minimum in the supplier’s reply before relying on the catalog price.',
    'Choose the matching quote request. Confirm the part and quantity if the plan link is missing.',
    'First Supply is saved here. Its two-box minimum would require 24 EA.',
    'Second Supply accepts one box of 12. The planned purchase meets that minimum.',
    'Third Supply quoted ten per pack. Check the conversion before comparing quantities.',
    'A changed specification blocks this award until the terms are checked.',
    'This supplier declined. Check current agreements before choosing among the remaining offers.',
  ],
  'mrp-task-arrival': [
    'Open Buyer report to trace an open purchase line to the build that needs it.',
    'PO 100 has two accepted arrivals. Open Builds for the six units expected October 23.',
    'MRP Date Lock can restrict earlier orders in pc/MRP. Companion counts the open quantity.',
    'SO 101 needs 10 EA for FRAME by October 20. Six are allocated from this arrival.',
    'All supply covers the ten units, but all ten arrive after the need date.',
    'Try bringing just these six units forward to October 20.',
    'Check the moved quantity. Leave the open balance at six for this portion.',
    'Preview the change to compare the original plan with the proposed delivery.',
    'Four units would still be late. Check every affected order for changes in coverage.',
    'Close the preview. No purchase order or supplier promise has changed.',
    'The other four units are still due October 25. Follow up on that delivery separately.',
  ],
  'mrp-task-promises': [
    'Open Buyer report in Purchase orders.',
    'Choose Supplier delivery for the requested-date report.',
    'Switch to Supplier promises to compare confirmed dates with actual completion.',
    'The supplier met one of two first promises. Two lines make this a small sample.',
    'Both lines met their latest promises. The two rates use the same completed lines.',
    'Open the count under Date changed to see which line moved.',
    'For SEAL, confirmation ACK-A promised October 18. ACK-B moved it to October 20.',
    'Completion on October 20 missed the first promise and met the revised one.',
    'Go back to supplier scores to check the line left out of both rates.',
    'Open the count under Excluded for this supplier.',
    'PIN has no recorded commitment. A missing date counts as neither a hit nor a miss.',
  ],
} as const satisfies Record<(typeof mrpTasks)[number]['id'], readonly string[]>;
