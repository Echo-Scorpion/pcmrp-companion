export const salesLessons = [
  {
    id: 'overview-sales',
    kind: 'overview',
    page: 'sales',
    title: 'Sales Orders overview',
    summary:
      'Follow a customer order from the register to the delivery schedule. See what is still due and what reaches planning.',
    terms:
      'introduction tour walkthrough beginner basics getting started search open orders balance remaining overdue monthly report by customer acknowledgment print schedule',
    steps: [
      [
        'Find the original',
        'Open Sales Orders. Search Orders by order number, customer, PO, part or serial. Use Order source to show imported orders, orders created here or both. Imported orders show open lines and the capture time.',
      ],
      [
        'Check a commitment',
        'Open Orders and select an order number. Read its status and revision before checking the quantity. If 3 of 10 are filled, 7 remain.',
      ],
      [
        'Read the dates',
        'Requested is the customer’s date. Promised is the date you committed to. Required is the date used for planning. A first promise stays visible when the date changes.',
      ],
      [
        'Print a customer copy',
        'On an open or fulfilled order, choose Print acknowledgment for prices and terms or Print schedule for dates and quantities. Neither action records a delivery.',
      ],
      [
        'Check outstanding orders',
        'Open Reports. Look up open lines, group them by required month or customer, or check promises overdue before a cutoff. Remaining also includes holds and unscheduled blanket quantities.',
      ],
    ],
    outcome:
      'You can distinguish open pc/MRP lines from Companion commitments and explain the balance still due.',
    tip: 'Check the stock unit and currency before comparing totals. The amounts are estimates. Printing leaves inventory and accounting unchanged.',
    related: ['new-sales', 'use-sales', 'blanket-sales', 'hold-sales'],
  },
  {
    id: 'new-sales',
    page: 'sales',
    title: 'Enter a new sales order from scratch',
    summary:
      'Start a blank order, check the customer and line dates, then see when a saved draft becomes firm demand.',
    terms:
      'create add make start enter entering first new sales order SO customer PO blank draft order entry customer directory address book contacts email phone find customer new customer CRM bill to ship to addresses payment terms currency price stock unit tax discount line dates requested promised required date fields confirm confirmation supervisor disabled greyed out grayed out missing planning demand',
    steps: [
      [
        'Start a blank order',
        'Open Sales Orders and choose New draft. Check the order date. Each line needs a part number and a positive quantity. To reuse a customer, open Customers and search for an account, name, contact or address. New customer creates an account here. Edit customer adds local contacts and destinations. Sales supervisors can correct existing entries. Imported details stay read only.',
      ],
      [
        'Identify the customer and delivery',
        'Enter the Account number and Customer or choose Find customer. Check the contact, billing and shipping destinations and choose Use on order. Review any replacements. Enter the new Customer PO, check Payment terms and enter the three-letter Currency. Verify Bill to and Ship to against the customer’s instructions. Orders keep their own copies when a customer record changes.',
      ],
      [
        'Check the part and price',
        'On Line 1, choose Find and select the correct part. Check Stock unit before entering Quantity. The example uses six FAB-001 brackets at USD 12.50 each. Verify Discount % and Tax %. Use zero only when you know it applies.',
      ],
      [
        'Set the three line dates',
        'Requested is when the customer wants the brackets, January 12. Promised is the date you agreed to, January 14. Required tells planning when the parts are needed, January 8. Repeat this check for every line or dated release.',
      ],
      [
        'Review and save the draft',
        'Choose Review draft. Check the customer PO, line count and estimate, then choose Save draft. Look for the CS number and Draft status. The six brackets still show zero going to planning.',
      ],
      [
        'Confirm the customer commitment',
        'A Sales supervisor checks the order and chooses Confirm order, enters a reason and confirms again. Check for Open status and 6 to planning on the delivery schedule. Confirmation creates no invoice or stock movement.',
      ],
    ],
    outcome:
      'The order keeps the same CS number. The draft records the request, and confirmation sends the eligible remaining quantity to Companion planning.',
    tip: 'If Confirm order is disabled, read the message above the schedule. Choose Edit draft to complete missing details, then review and save again. If the button is absent, ask a Sales supervisor to review the order.',
    related: ['blanket-sales', 'use-sales', 'hold-sales'],
  },
  {
    id: 'blanket-sales',
    page: 'sales',
    title: 'Schedule blanket releases and check the unscheduled balance',
    summary:
      'Add a second delivery to a blanket line on a mixed sales order. Check what stays unreleased and what goes to planning.',
    terms:
      'sales order blanket line quantity release releases scheduling schedule dates split partial deliveries mixed schedule regular standard line firm demand remaining unscheduled balance unreleased allowance limit cap over limit amend amendment',
    steps: [
      [
        'Identify the blanket line',
        'Open Orders and select the CS number. This example has four brackets on a regular line and a separate blanket for 50 plates. The first release covers 10 plates, leaving 40 unreleased.',
      ],
      [
        'Choose the right line to change',
        'A Sales supervisor chooses Amend order. Go to Line 2 and check Blanket quantity. When starting a new draft, select Blanket line before confirmation and enter the full allowance there.',
      ],
      [
        'Schedule a blanket release',
        'Under Blanket releases, choose Add release. In Release 2 enter 15 as the Release quantity. Fill in its own Requested, Promised and Required dates. Leave the first release and the regular line unchanged.',
      ],
      [
        'Check the unscheduled balance',
        'The editor should show 25 EA unreleased. The two releases use 10 plus 15 of the 50 plates. If the editor shows over the limit, recheck the release quantities against the agreed allowance.',
      ],
      [
        'Save and verify the mixed schedule',
        'Choose Review amendment, enter the customer’s reason and choose Apply amendment. The blanket row summarizes the two releases. Check that it shows 25 to planning and 25 unreleased. The four regular brackets keep their own date and balance.',
      ],
    ],
    outcome:
      'Only the dated releases contribute firm blanket demand. Reports → Remaining includes the unscheduled balance when the required date filters are clear.',
    warning:
      'Do not add the blanket row to its release rows. That would count the same plates twice. The price estimate covers the full allowance.',
    related: ['new-sales', 'hold-sales', 'overview-sales'],
  },
  {
    id: 'use-sales',
    page: 'sales',
    title: 'Copy an open order to a new draft',
    summary:
      'Copy selected pc/MRP lines for a repeat order, give it a new customer PO and verify the saved revision.',
    terms:
      'duplicate repeat create sales order copy line draft pc/MRP purchase order bill to ship to terms unit price tax discount currency serial blanket release schedule confirm',
    steps: [
      [
        'Choose the source',
        'Search Orders and open the imported order number. Match the customer and part. Check Ordered, Filled and Remaining.',
      ],
      [
        'Choose what to copy',
        'Select the lines and choose Copy selected to draft. With no selection, Copy all open lines includes every open line on that order. Review the count and choose Create duplicate draft.',
      ],
      [
        'Check the new order',
        'Look for the new CS number and the Copied from entry. A copy of 10 ordered and 3 filled starts with all 10 ordered and zero filled. Confirm the new quantity with the customer.',
      ],
      [
        'Save the new reference',
        'Choose Edit draft, enter the new Customer PO, then Review draft and Save draft. Find the new revision in Revision history. You can return later to complete the details.',
      ],
      [
        'Prepare for confirmation',
        'Verify the account, contact, addresses, terms, currency and stock unit. Set price, discount and tax on each line. Enter zero only when that amount really is zero. Add requested, promised and required dates.',
      ],
      [
        'Schedule a blanket',
        'For a blanket of 50, add two dated releases of 10 and 15. Only 25 are scheduled. The other 25 stay available for later release. A supervisor checks the order and supplies a reason to confirm it.',
      ],
    ],
    outcome:
      'The original stays unchanged. The new draft has its own revision history and creates no demand until confirmation.',
    warning:
      'A copy is for a separate customer commitment. If the original PO or serial is already in use, review the original order before continuing.',
    related: ['new-sales', 'blanket-sales', 'overview-sales', 'hold-sales'],
  },
  {
    id: 'hold-sales',
    page: 'sales',
    title: 'Put an order on hold and release it',
    summary:
      'Pause an open commitment, keep the delivery history and verify what returns to Companion planning.',
    terms:
      'supervisor pause stop resume release hold remove block backlog assembly unposted fulfill cancel amend change promise revision history retry lost reply',
    steps: [
      [
        'Review the open order',
        'A Sales supervisor opens Orders, checks the customer PO and revision and reads the remaining quantity. Use a hold if the customer needs a temporary pause.',
      ],
      [
        'Record the hold',
        'Choose Place on hold. Enter the reason and confirm the action. The order shows On hold. Its outstanding balance stays in the Remaining report and leaves planning.',
      ],
      [
        'Recheck before release',
        'Verify delivery instructions and dates with the customer. Use Amend order if they changed. To resume, choose Release hold, give the reason and confirm.',
      ],
      [
        'Check the result',
        'Find both actions in Revision history. Compare Remaining with the quantity going to planning. If 3 of 10 have been filled, at most 7 can return. An aerial still classified as Part stays on backlog.',
      ],
    ],
    outcome:
      'The same order retains its filled quantity and records who paused and released the balance.',
    warning:
      'If the reply is lost, choose Retry same request. If the revision changed, reopen the latest revision and check it before acting again.',
    related: ['use-sales', 'overview-sales'],
  },
] as const;

export const salesCaptions = {
  'overview-sales': [
    'Open Sales Orders to find out what a customer is still waiting for.',
    'SO-10 is an imported order. Open it to check how many items are still due.',
    'Orders shows imported orders and commitments created here together.',
    'Open a confirmed Companion order by its CS number.',
    'The schedule shows three dates and the balance. Seven brackets still need to reach this customer.',
    'Print acknowledgment includes terms and prices. Print schedule gives a copy without prices.',
    'Reports brings the outstanding lines together across Companion orders.',
    'Check the required date and remaining quantity on the order line.',
    'The open estimate covers seven brackets at USD 12.50 each. It creates no invoice.',
  ],
  'new-sales': [
    'Open Sales Orders to enter a new customer order.',
    'Choose New draft. You can save an order date, part and positive quantity before you know every detail.',
    'Enter the account, customer and PO. Check both addresses, payment terms and currency before confirmation.',
    'Use Find on the first line to check the part against pc/MRP.',
    'Select FAB-001. Its stock unit is EA, so enter the number of brackets.',
    'Enter six at USD 12.50 each. Verify the discount and tax. Both are zero on this sample order.',
    'Requested is January 12. Promised is January 14. Set Required to January 8 so planning knows when parts are needed.',
    'Choose Review draft to check the customer PO, line count and estimate.',
    'Save the draft. The order receives a CS number and still creates no demand.',
    'Check the three dates. A Sales supervisor can now choose Confirm order.',
    'Record why the commitment is approved and confirm the order.',
    'The order is open. Six brackets now go to Companion planning. No invoice or stock movement was posted.',
  ],
  'blanket-sales': [
    'Open Sales Orders to schedule another blanket delivery.',
    'Find the customer commitment in Orders.',
    'Open CS-000015. It combines regular brackets with a blanket for mounting plates.',
    'As a Sales supervisor, choose Amend order to update the schedule.',
    'On Line 2, the first release uses 10 of 50 plates. Choose Add release for the next delivery.',
    'Enter 15 for Release 2. Keep the original blanket quantity at 50.',
    'Check the requested and promised dates. Give this release its own required date for planning.',
    'The two releases use 25 plates. Another 25 stay unreleased.',
    'Review the amendment. The estimate still covers the full blanket allowance.',
    'Record the customer’s instruction for this delivery.',
    'Apply the amendment to the current order.',
    'The blanket sends 25 plates to planning. The four regular brackets remain separate. Count each release once.',
  ],
  'use-sales': [
    'Start a repeat order in Sales Orders.',
    'Search the order register for SO-10.',
    'Open SO-10 and check the original quantity and deliveries.',
    'Select just the bracket line for this repeat order.',
    'Copy the selected line to a new Companion draft.',
    'Check the source order and line count, then create the draft.',
    'The new CS number keeps a link to SO-10. The original three deliveries stay on SO-10.',
    'Edit the draft to identify the new order.',
    'Enter the separate customer PO. Check that the customer actually wants all ten brackets again.',
    'Review the draft. Missing prices and tax still need a decision before confirmation.',
    'Save the draft. You can complete the remaining details later.',
    'Revision 2 records your edit. The draft stays out of planning until a supervisor confirms it.',
  ],
  'hold-sales': [
    'A Sales supervisor can pause an open order when delivery instructions change.',
    'Choose Orders to find the commitment.',
    'Open CS-000012 and check the remaining balance.',
    'Place the order on hold while the customer checks the delivery address.',
    'Record the reason so another supervisor can follow up.',
    'Confirm the hold to pause the remaining quantity.',
    'The order keeps the three filled brackets. The remaining seven leave planning.',
    'After checking the address and dates, release the hold.',
    'Record what the customer confirmed.',
    'Confirm the release against the current revision.',
    'Revision history preserves both reasons on the original order.',
    'Only the seven outstanding brackets return to Companion planning.',
  ],
} as const;
