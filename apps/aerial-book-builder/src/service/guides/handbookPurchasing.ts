import type { Chapter } from './handbook';

export const purchasing: Chapter[] = [
  {
    goal: 'buy',
    lesson: 'net-demand',
    title: 'Work out how many pieces to buy',
    summary: 'Read the shortage first. Then check the supplier’s pack size and delivery date.',
    example:
      'Orders need eight seals. The shelf minimum is five. Ten seals can be used. No other supply or reservations apply. A supplier sells packs of five.',
    words: ['MRP', 'Planning eligible', 'Shelf minimum', 'Pack size'],
    terms: 'replenish min max how much make buy quantity why short incoming',
    steps: [
      [
        'Find the seal',
        'Open **Purchasing → MRP**. Check the planning date and source time. Choose the **Make or buy** quantity on the seal row to open **Why this quantity?**',
      ],
      [
        'Explain the gap',
        'Read **Order demand** and **Shelf requirement**. The plan needs 8 + 5 = **13**. Check **Stock and purchase orders** and **How supply was applied**. Ten applied here leaves **3** short. Count the shelf target only once.',
      ],
      [
        'Check the buying unit',
        'Under **Suppliers**, verify the supplier, pack size, price break and minimum order. With five per pack and no higher minimum, one pack covers three and leaves two extra. Check any over-maximum warning.',
      ],
      [
        'Check time separately',
        'Read **Delivery risks** even if the shortage falls to zero later. Choose **Why?** for the order, quantity and due date. If delivery follows the need, ask about an earlier date before buying more.',
      ],
    ],
    outcome:
      'The shortage is three pieces. The proposed buy is one pack of five. No order has been placed.',
    fix: [
      'Pack size is unknown',
      'Check the part record and ask for a quote in stock units. An EA label alone cannot tell you how many pieces the supplier ships together.',
    ],
    see: ['plan-list', 'supplier-terms', 'delivery-risk', 'mrp-task-minimums'],
  },
  {
    goal: 'buy',
    lesson: 'quote',
    title: 'Request prices and compare the delivered cost',
    summary:
      'Get two offers for the same need. Include whole packs and freight before choosing a supplier.',
    example:
      'You need seven seals. One supplier sells a box of ten for $30 plus $8 freight. Another offers individual seals at $4.50 with free shipping. Both have confirmed no other charges.',
    words: ['RFQ', 'Stock unit', 'Pack size', 'Freight'],
    terms: 'quotes vendor supplier reply landed price break delivered cost request quotation',
    steps: [
      [
        'Ask for seven',
        'In **Purchasing → Quotes**, choose **New request**. Find the part and confirm EA. Enter **7**. Choose both suppliers. Check **Requests to create**, then **Save quote request**. Keep the RFQ number.',
      ],
      [
        'Check each supplier copy',
        'Choose **Supplier to print** and check the name and quantity before **Print RFQ**. Send each supplier their own request through your normal channel. Saving it sends nothing.',
      ],
      [
        'Enter the replies',
        'Open the saved request. Choose **Record reply** for each supplier. For the box use the pack price, ten stock units per pack and $8 freight. For loose pieces use the each price. Check currency, validity, lead time and other terms before **Save reply**.',
      ],
      [
        'Compare the totals',
        'One box costs **$38** delivered and leaves three extra seals. Seven loose pieces cost **7 × $4.50 = $31.50**. Check that the loose supplier can deliver in time.',
      ],
      [
        'Check for existing orders',
        'Read **Related orders**. Under **Supplier totals** check the supplier, currency and chosen lines. Only choose **Create draft PO** when a new order is needed.',
      ],
    ],
    outcome:
      'Loose pieces save $6.50 on this delivery even though the box has the lower price per piece. A draft still needs review.',
    fix: [
      'The delivered total is blank',
      'Check for missing lines, mixed currencies, expired terms and unconfirmed charges. Enter zero only for a charge the supplier confirmed as zero.',
    ],
    see: ['quote-replies', 'quote-cost', 'quote-award', 'quotes-task-split', 'po-draft'],
  },
  {
    goal: 'buy',
    lesson: 'po-draft',
    title: 'Take a purchase order through approval',
    summary:
      'Check the stock conversion and full cost. Find out whether the order was actually issued.',
    example:
      'A supplier quoted two packs of five. Merchandise is $990 and freight is $20. Other charges are zero. The first reviewer has a $1,000 limit.',
    words: ['PO', 'Draft', 'RFQ', 'Freight', 'Pending'],
    terms: 'submit purchase approvals buyer approval limit issue verified order',
    steps: [
      [
        'Check the offer',
        'Open **Purchasing → Purchase orders**. If you see **View quotes**, give the RFQ number and line to a buyer who can prepare orders. If you can prepare orders, choose **Start from a quote** and open the RFQ. Check the supplier, currency and existing orders. Choose **Create draft PO** and note the draft number.',
      ],
      [
        'Check the conversion',
        'Enter payment terms, ship-to and requested delivery. Check the expected date on each line. Enter **2** packs for **Order quantity**. **Stock quantity** should show 10. Confirm the charges.',
      ],
      [
        'Pass the draft to a reviewer',
        'Use **Save draft** to keep unfinished work. When ready choose **Submit for approval**. Open **Awaiting approval** and check the same number.',
      ],
      [
        'Check the full amount',
        'The reviewer checks dates, units and total including charges. Here $990 + $20 = **$1,010**. That exceeds $1,000. Leave the decision to a reviewer with the required authority.',
      ],
      [
        'Verify the result',
        'Read the destination before any decision. **Approval only** records the decision in Companion. Only an enabled, authorized practice issue can produce a verified pc/MRP PO number here. Check the order status and **History**.',
      ],
    ],
    outcome:
      'An approved order can still be waiting. Confirm the actual PO number and **Open** status before treating the quantity as issued.',
    fix: [
      'The approval reply is missing',
      'Reopen the same order. Review **History** and use **Check pc/MRP** if offered. Wait for the check before deciding on any next action.',
    ],
    see: ['po-approve', 'po-precision', 'po-delivery', 'buyer-task-substitute'],
  },
  {
    goal: 'buy',
    lesson: 'split-promise',
    title: 'Record two promised deliveries on one line',
    summary: 'Keep the ordered amount intact and show which pieces may arrive late.',
    example:
      'The open line is two packs of five. The supplier promises six pieces Tuesday and four Friday. The job needs all ten Tuesday.',
    words: ['PO', 'Split promise', 'Need-by date', 'Stock unit'],
    terms: 'split dates shipment promise confirmed installments expected receipt',
    steps: [
      [
        'Check the open line',
        'Open the issued order in **Purchase orders**. Confirm the supplier, part, line and any receipts. Two open packs of five are **10 EA**.',
      ],
      [
        'Enter the supplier reply',
        'Choose **Record supplier confirmation**. Enter the reference, **Acknowledged on** date and first **Promised delivery**. Verify the requested date on that line.',
      ],
      [
        'Enter both portions',
        'Choose **Split delivery**. Enter **6** for Tuesday and **4** for Friday in stock units. Check the total of ten and the four late pieces.',
      ],
      [
        'Check the saved dates',
        'Choose **Save confirmation**. Reopen the order and read both dates and quantities. Check the affected build and tell the buyer which four are late.',
      ],
    ],
    outcome:
      'The line still covers ten pieces. Only six are promised by Tuesday. Both dates remain visible and the delivery itself still needs a receipt.',
    fix: [
      'Save is unavailable',
      'Check that the dates are distinct and quantities total the amount shown. Check for a receipt since you opened the order before using **Update confirmation**.',
    ],
    see: ['po-change', 'buyer-task-split-impact', 'mrp-task-arrival', 'mrp-task-promises'],
  },
  {
    goal: 'receive',
    lesson: 'po-receive',
    title: 'Receive a short shipment once',
    summary:
      'Record what arrived, what the slip says and what is still due. Check the original request if the reply is missing.',
    example:
      'On an enabled practice order, 12 pieces are open. The slip says 10. You count 9. The material needs inspection.',
    words: ['Receiver', 'Stock unit', 'Hold', 'Freight'],
    terms: 'packing slip count missing short delivery partial receive receipt lost reply',
    steps: [
      [
        'Match the shipment',
        'With receiving access, open **Purchasing → Purchase orders → Receiving**. Check the PO, supplier, part, line and **Remaining**. Count in the stock unit shown.',
      ],
      [
        'Record both counts',
        'Choose **Receive**. Enter the packing slip reference and received date. Enter **9** in **Quantity received** and **10** in **Slip quantity**. The slip is one higher than the count. Tell the buyer.',
      ],
      [
        'Check charges and destination',
        'Check **Freight this delivery** against prior receipts. If the approved freight was already used, investigate any new fee before confirming. Choose **Hold for inspection**, then **Receive into inspection** once.',
      ],
      [
        'Find the evidence',
        'Open **Receipt history** and match the receiver number and slip. Verify **9** in inspection and **3** remaining. Record a later delivery against the same line with its own slip.',
      ],
    ],
    outcome:
      'Twelve minus nine leaves three due. The one missing from the slip is already part of those three. None of the held pieces is usable yet.',
    fix: [
      'No confirmation appeared',
      'Keep the slip and original order open. Use **Check order** when offered. Look for the receiver in **Receipt history** and check pending work before entering anything again.',
    ],
    see: [
      'receipts-task-short-delivery',
      'po-delivery',
      'freight-compare',
      'receiver-documents',
      'box-labels',
    ],
  },
  {
    goal: 'receive',
    lesson: 'po-return',
    title: 'Decide between a return and a count correction',
    summary:
      'Use the actual arrival to decide what to record. Trace the good pieces, the returned pieces and the balance due.',
    example:
      'A practice order is for ten seals. All ten arrive and go into inspection. Eight pass. Two are faulty. Compare this with recording ten when only eight arrived.',
    words: ['Receiver', 'Hold', 'Debit', 'Credit'],
    terms:
      'reject rejected defective damaged count correction inspection return to vendor miscount',
    steps: [
      [
        'Check the original count',
        'In **Purchase orders → Receiving**, match the receiver and slip to the ten seals. Verify the inspection balance. If the pieces have already moved to usable stock, ask the receiving lead to review the movement.',
      ],
      [
        'Release the good seals',
        'On the held receiver choose **Release** for **8** after inspection. Check that two are still held. The order already received all ten.',
      ],
      [
        'Record the two that leave',
        'When the two faulty pieces actually go back, choose **Return to vendor**. Enter **2** in **Quantity from inspection**, the inspection date and reason. Confirm the return. Match the debit to the receiver.',
      ],
      [
        'Keep the shipping proof',
        'After Shipping confirms the handoff, choose **Record pickup** on the debit. Enter the carrier, receipt or tracking reference, date and quantity. Check **Credit expected** for the supplier response.',
      ],
      [
        'Compare a recording error',
        'If only eight arrived and all ten are still recorded on hold, use **Correct** instead. Enter **2** as the positive **Quantity to subtract**. Give a reason and choose **Correct receipt**. Check eight in inspection and two remaining.',
      ],
    ],
    outcome:
      'After the return, eight are usable, two returned and zero due. A count correction leaves two due and creates no supplier debit. Use just the path that fits the arrival.',
    fix: [
      'The count correction is blocked',
      'In **Receiver documents**, find the original and choose **Refer count**. Record the actual arrival and blocker. Ask the receiving lead to review movements and billing before any adjustment.',
    ],
    see: ['po-inspect', 'po-correct', 'receipts-task-lot-pickup', 'supplier-credit'],
  },
  {
    goal: 'receive',
    lesson: 'supplier-credit',
    title: 'Follow a return through credit or replacement',
    summary:
      'Check how many returned pieces still need a supplier answer. Match a replacement to a verified delivery.',
    example:
      'Four pieces were returned. The supplier credits two and agrees to replace one at no charge. One piece still needs an answer.',
    words: ['Debit', 'Credit', 'Receiver', 'PO'],
    terms: 'replacement no charge supplier response debit assign link delivery',
    steps: [
      [
        'Match the return',
        'Under **Purchase orders → Credit expected**, select the PO. Confirm the debit, receiver, part, return quantity and reason. Use **Assign follow-up** for a buyer and due date.',
      ],
      [
        'Record each answer',
        'An approver chooses **Record supplier response**. Enter **2** covered by **Credit received** with the supplier credit reference. Record **1** separately under **No-charge replacement agreed** with the agreement reference.',
      ],
      [
        'Check the remaining piece',
        'Four minus two minus one leaves **one** needing a reply. Under **Replacements**, search the agreement. A promise adds no stock. Check the separate order for the replacement.',
      ],
      [
        'Link the verified receipt',
        'After receipt and inspection on the separate zero-price order, choose **Link delivery** on the original debit. Match the PO, receiver and slip. Assign **1** accepted piece and choose **Link verified delivery**.',
      ],
    ],
    outcome:
      'Two pieces have a credit reference. One has a linked replacement. One needs follow-up. Linking the delivery keeps the original receipt count intact.',
    fix: [
      'The same delivery is on another debit',
      'Use **Check delivery** to inspect earlier links and the unassigned quantity. Allocate only accepted pieces still free. Pass the actual credit document to accounting separately.',
    ],
    see: ['replacements', 'receipts-task-replacement-split', 'buyer-task-order-trace'],
  },
  {
    goal: 'buy',
    lesson: 'use-lead-times',
    title: 'Measure how long a delivery takes to become usable',
    summary:
      'Follow one release through split deliveries and inspection. Separate arrival from the day the shop can use everything.',
    example:
      'A release for ten starts March 1. Six pass inspection March 5. All ten arrive by March 9. The final two clear inspection March 11.',
    words: ['Lead time', 'Blanket', 'Release', 'Hold'],
    terms: 'supplier performance elapsed first usable observed estimate late promise',
    steps: [
      [
        'Find the right group',
        'In **Purchasing → Lead Times → Purchased parts**, enter the PO, supplier or part. Select the matching part. Compare the supplier and unit. The estimate uses the full group history.',
      ],
      [
        'Check when the clock starts',
        'On the order row read **Start**. Use the release date of March 1. The blanket agreement may have been signed months earlier.',
      ],
      [
        'Compare three dates',
        'First usable on March 5 took **4 days**. Full arrival on March 9 took **8 days**. Full usable on March 11 took **10 days**. Check the quantities and **Estimate input**.',
      ],
      [
        'Compare the promises',
        'Under **Arrival vs promise**, March 9 missed the first promise of March 7 and met the revised March 9 promise. Read the exclusions before relying on the estimate.',
      ],
    ],
    outcome:
      'The release contributes one completed sample, even with several partial deliveries. A suggestion leaves the existing plan alone until reviewed and selected.',
    fix: [
      'There is no full usable date',
      'Check for held or returned pieces. Eight usable and two returned can leave zero due while the ten-piece target is still unmet.',
    ],
    see: ['publish-lead-times', 'mrp-task-promises'],
  },
];
