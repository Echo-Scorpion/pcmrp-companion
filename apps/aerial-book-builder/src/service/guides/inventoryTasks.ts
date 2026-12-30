import type { Guide } from './guide';

export const inventoryTasks = [
  {
    // IN1 and IN6
    id: 'inventory-task-search-impact',
    page: 'inventory',
    title: 'Save a search and preview a part type change',
    summary:
      'Reuse a filter, select parts across searches and check what would disappear from Shortages.',
    terms:
      'my saved searches favorites favourite filters load run again personal device missing type preview impact policy change hidden shortages MRP lead days next Book',
    steps: [
      [
        'Keep a search you use often',
        'In **Advanced search**, enter the part number or description and any filters you need. Expand **My saved searches**, enter a recognizable **Search name** and choose **Save search**. The filters and sort order belong to your sign-in on this device.',
      ],
      [
        'Run it against current inventory',
        'Select the saved search. Choose **Run search** to see current matches or **Load filters** to edit the criteria first. If a part type has been renamed, review the exact filter before relying on an empty result.',
      ],
      [
        'Check the full selection',
        'Select FAB-001 in the results. Search for FAB-020 and select it too. Check the number of selected parts, including those outside the current results. With assignment permission, choose the proposed type **FAB**.',
      ],
      [
        'Read the preview before applying anything',
        'Choose **Preview impact**. Compare the before and after rows, then check **Hidden in Shortages**, **Hidden in MRP** and affected sales orders. In this example two outstanding requirements would disappear from Shortages. The demand still exists.',
      ],
      [
        'Follow up on the earliest Book',
        'Check SO 5001 and the indicated assembly with the planner. Book sections and forced work orders still need review. Stop here to leave the policy unchanged. If you edit the proposal, preview it again.',
      ],
    ],
    outcome:
      'The search is ready to reuse. You have identified two parts and one order to review without saving a shared change.',
    tip: 'The preview shows totals and up to 20 sample rows and orders. A part hidden on both boards counts once in Newly hidden parts.',
    related: ['find-part', 'assign-type', 'part-types'],
  },
  {
    // IN2 and IN3
    id: 'inventory-task-stock-recount',
    page: 'inventory',
    title: 'Check stock timing and request a recount',
    summary:
      'See why a purchase can be late even with zero To Make, then record what you counted in Stores.',
    terms:
      'stock and demand timeline eligible restricted held late PO due after need wrong on hand stockroom mismatch missing units recount case compare current capture physical count discrepancy variance negative Stores Paint',
    steps: [
      [
        'Separate usable stock from the total',
        'Open the part and expand **Stock and demand timeline**. Check the capture and each area. In this example eight pieces are on hand. Three are restricted, leaving five eligible in Stores.',
      ],
      [
        'Compare the need and delivery dates',
        'Seven pieces are needed on October 20. Five come from stock. PO 000516 is due on October 22. **To Make** can show zero even though the last two pieces are expected after the need date. Follow up on that timing separately.',
      ],
      [
        'Open one case for the suspect area',
        'If the shelf looks different, expand **Review a balance or request a recount**. Check existing cases first. Choose **Stores** and **Unexpected balance**, then **Request recount**. If the reply is lost, use **Retry the same count request**.',
      ],
      [
        'Compare again before recording',
        'On your open case choose **Compare current capture**. Check the current area balance and any changes since the request. A receipt total or a change between captures alone cannot explain the discrepancy. Recheck the shelf if the balance changed.',
      ],
      [
        'Record only what you counted',
        'Enter the physical total in **Observed stock units**. Here the count is four, even though the balance says five. Choose **Record count only**. Check that the case shows four against five and a variance of −1.',
      ],
    ],
    outcome:
      'The case records one fewer piece than the captured balance. Stock, receipts and Planning remain unchanged.',
    warning:
      'Keep restricted pieces separate. Refer the discrepancy to the person authorized to investigate a stock adjustment.',
    related: ['stock-detail', 'delivery-risk', 'inventory-task-lot-jobs'],
  },
  {
    // IN4 and IN5
    id: 'inventory-task-pack-quote',
    page: 'inventory',
    title: 'Test a pack price and request a quote from one supplier',
    summary:
      'Estimate material cost for 17 pieces, then check the actual shortage and selected recipient in a new request.',
    terms:
      'test quantity unit price per each EA pack rounding minimum order excess next break material subtotal freight unknown request quote from one supplier RFQ suggested buy requested quantity',
    steps: [
      [
        'Test a quantity in stock units',
        'Open the part and choose **Pricing**. Check the supplier, catalog date, currency and unit conversion. Enter 17 in **Test quantity in EA**. First Supply sells packs of ten, so two packs provide 20 pieces with three extra.',
      ],
      [
        'Check which break applies',
        'At two packs the example price is USD 1.05 per piece. The material subtotal is USD 21 for all 20 pieces. The next break requires three packs. Confirm current terms and freight separately. If units or price breaks need review, resolve them first.',
      ],
      [
        'Start with the intended supplier',
        'With Purchasing access, choose **Purchasing** and find the supplier under **Supplier terms**. Check the vendor part and pack size. Choose **Request quote** on the First Supply row.',
      ],
      [
        'Check the draft against the real need',
        'The test quantity stays in Pricing. This part is seven pieces short. The requested quantity starts at seven EA and the suggested buy is one pack of ten. Check any edits already in the draft, the stock unit and the recipient in **Quote request preview**.',
      ],
    ],
    outcome:
      'You have compared the pack cost and checked a draft for First Supply. Nothing has been sent or ordered.',
    related: ['supplier-prices', 'part-purchasing', 'quote'],
  },
  {
    // IN7
    id: 'inventory-task-lot-jobs',
    page: 'inventory',
    title: 'Trace a receipt lot to confirmed jobs',
    summary:
      'Use the exact lot and receiver to separate linked work orders from other possible parent assemblies.',
    terms:
      'trace a receipt lot batch number suspect lot quality hold actual use issue record consumed job affected builds chain of custody unconfirmed unverified design parent receiver lot evidence unknown',
    steps: [
      [
        'Start from the component',
        'Open the part and choose **Where this part is used**. The parent assemblies come from the design. Each is a possible use. With Purchasing access, expand **Trace a receipt lot**.',
      ],
      [
        'Match the receiving record',
        'Copy the exact lot, including case and punctuation. Enter **Batch-7** and choose **Search lot**. Verify the capture and source reference. Match receiver 000123, PO 000516, line 0001 and the five accepted pieces.',
      ],
      [
        'Follow each issue to its job',
        'Read the issue identifier, job, parent, quantity, unit and receipt link together. In this example I1 and I2 each link two pieces to a specific job. The four linked pieces do not establish where the fifth piece went.',
      ],
      [
        'Keep the other parents separate',
        'Two jobs have confirmed issue records. The other three parents are unverified. Expand **Unconfirmed issue records** when present and review the reason for each gap. A matching part or date alone cannot confirm consumption.',
      ],
    ],
    outcome:
      'You can name the two linked jobs, WO-1 and WO-2, and explain why three design parents still need evidence.',
    warning:
      'If evidence is unavailable or the exact lot has no matching receipt, actual use remains unknown. Verify the original movement records before narrowing a hold.',
    related: ['where-used', 'part-purchasing', 'inventory-task-stock-recount'],
  },
] as const satisfies readonly Guide[];

export const inventoryTasksCaptions = {
  'inventory-task-search-impact': [
    'Open Advanced search to save criteria you use often.',
    'Start with FAB-001. You can include location and stock filters too.',
    'Expand My saved searches for this sign-in on this device.',
    'Give the search a name you will recognize later.',
    'Save the filters and sorting. The matching rows can change.',
    'Run the selected search against current inventory.',
    'Select FAB-001 for review.',
    'Find the second part. The first selection stays checked across searches.',
    'Add FAB-020 and check the selection count.',
    'Choose FAB as the proposed type for both parts.',
    'Preview impact checks the proposal without saving it.',
    'Two parts would disappear from Shortages even though their requirements remain.',
    'Check the next Book candidate, SO 5001. Stop here to leave the shared policy unchanged.',
  ],
  'inventory-task-stock-recount': [
    'Open the component whose balance you want to check.',
    'Expand Stock and demand timeline to see the sources behind To Make.',
    'Eight are on hand. Three are restricted, leaving five eligible in Stores.',
    'Seven are needed on October 20. The last two are due on October 22, even though To Make is zero.',
    'If the shelf looks different, open the recount panel and check existing cases.',
    'Check the area. Stores shows five eligible pieces.',
    'Choose Unexpected balance when the cause is still unknown.',
    'Request one recount for this area. The balance stays at five.',
    'Compare the current capture again before entering your count.',
    'Enter all four pieces you counted in Stores. Companion calculates the difference.',
    'Record count only saves the observation for review.',
    'Four counted against five leaves a variance of minus one. Stock has not been adjusted.',
  ],
  'inventory-task-pack-quote': [
    'Open the part to compare the supplier pack with your stock unit.',
    'Use Pricing to check the catalog date, currency and conversion.',
    'Try a quantity of 17 individual pieces.',
    'First Supply sells ten per pack. Two packs provide 20 pieces, three more than the test quantity.',
    'At USD 1.05 per piece, the 20 pieces cost USD 21 before freight.',
    'The next price break requires three packs, or 30 pieces.',
    'Freight is unknown. Confirm current terms with the supplier.',
    'Switch to Purchasing to start a quote for the actual shortage.',
    'To request a quote from one supplier, choose Request quote on the First Supply row.',
    'The request starts at seven EA, the current shortage. The pricing test stays separate.',
    'The suggested buy is one pack of ten. Review the stock quantity before continuing.',
    'Check First Supply in the preview. The request is still a draft.',
  ],
  'inventory-task-lot-jobs': [
    'Open the component named on the receiving record.',
    'Where this part is used lists possible parent assemblies from the design.',
    'With Purchasing access, open Trace a receipt lot.',
    'Enter Batch-7 exactly as printed, including the capital B and the hyphen.',
    'Search the selected capture for the exact lot.',
    'Verify receiver 000123, PO 000516 and line 0001. Five pieces were accepted.',
    'Two confirmed issues link this lot to jobs. Check both quantities and the receipt ID.',
    'Issue I2 links two pieces from receipt R1 to job WO-2.',
    'Three more parents are possible uses. Keep them unverified until movement records link them to this lot.',
  ],
} as const satisfies Record<(typeof inventoryTasks)[number]['id'], readonly string[]>;
