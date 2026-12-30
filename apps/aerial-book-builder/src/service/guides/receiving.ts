import type { Guide } from './guide';

export const receiving: Guide[] = [
  {
    id: 'po-receive',
    page: 'purchase-orders',
    revision: {
      number: 2,
      step: 'Check freight',
      note: 'Check the remaining freight allowance before recording another delivery.',
    },
    title: 'Receive all or part of a purchase order',
    summary:
      'Record the stock units that arrived and check the remaining balance on a practice order.',
    terms:
      'partial delivery receive only part of an order PO packing slip quantity disputed supplier count short shipment stock each boxes remaining open balance incoming material receiving',
    steps: [
      [
        'Find the issued PO',
        'With receiving access, open **Purchasing → Purchase orders → Receiving**. Match the PO number, supplier and line to the packing slip. Check the **Remaining** quantity and the stock unit. Receiving requires an enabled practice connection.',
      ],
      [
        'Count the stock units',
        'Choose **Receive** on the part. Enter the actual **Packing slip** and **Received date**. Replace the suggested full balance with the actual **Quantity received**. If a box holds 5 EA and you received one box, enter 5 EA.',
      ],
      [
        'Compare the slip',
        'If the supplier lists a count, enter **Slip quantity** in stock units. Leave it blank if unknown. With 12 open, a slip for 10 and a count of 9, review the 1 short with the buyer. The PO has 3 left. Do not add the 1 again.',
      ],
      [
        'Check freight',
        'Check **Freight this delivery**. If the first delivery used the approved $8, the next normally shows $0. A new $3 fee on another slip requires **Add extra freight**, a reason and approval by someone with both receiving and approval access. The limit covers the whole order. Compare invoice references separately. Receipt freight alone cannot establish payment.',
      ],
      [
        'Choose the destination',
        'For usable material, choose **Receive into stock**. For items that need inspection, select **Hold for inspection** and **Receive into inspection**. Check the destination on the form before you confirm.',
      ],
      [
        'Verify the receipt',
        'Expand **Receipt history** and find the receiver number and slip. Check **Usable**, **Inspection** and **Remaining**. If 5 of 10 arrived, 5 remain on the line. Record the next delivery against this same PO with its own slip. You cannot reuse a slip on the same line. If the slip was already entered, check its receiver before proceeding.',
      ],
    ],
    outcome:
      'The receipt records only what arrived. Material in inspection stays separate from usable stock.',
    warning:
      'If confirmation is missing, use **Check pc/MRP** on the original order before entering another receipt.',
    related: ['po-inspect', 'po-return', 'po-delivery', 'receiver-documents', 'freight-compare'],
  },
  {
    id: 'freight-compare',
    page: 'purchase-orders',
    title: 'Compare supplier freight to the receivers',
    summary:
      'Find an extra charge on a split shipment without changing stock or paying an invoice.',
    terms:
      'freight billed twice double charge invoice shipping cost fee receiver difference partial order duplicate charge',
    steps: [
      [
        'Find the PO',
        'Under **Purchase orders**, open **Orders** and find the PO number. Use **Freight to review** to see existing differences, including on completed orders. In **Receiving**, compare approved freight with the amount assigned to receivers. Extra fees appear separately.',
      ],
      [
        'Match the invoice',
        'With permission to prepare orders, choose **Compare invoice**. Enter the invoice number and its freight for this PO. Enter 0 for no charge. Select the receivers on the invoice, matching the slip and part. A receiver belongs to only one current comparison.',
      ],
      [
        'Check the difference',
        'If the invoice shows 16 and the two receivers show 8 and 0, the invoice is 8 above the receiver total. Choose **Save comparison** and check the difference with the supplier before payment.',
      ],
      [
        'Correct an entry',
        'Use **Correct comparison** for a corrected bill or a wrong selection. Give the reason and save. The earlier entry remains in **History**.',
      ],
    ],
    outcome: 'The comparison stays with the order. It does not change the PO, stock or accounting.',
    related: ['po-receive', 'receiver-documents'],
  },
  {
    id: 'receiver-documents',
    page: 'purchase-orders',
    title: 'Print a receiver or save its history to Excel',
    summary:
      'Check the original receipt, inspection decisions and current balances for a packing slip.',
    terms:
      'print receiver documents packing slip export Excel spreadsheet receiving report receipt original price evidence box labels print labels Save as PDF inspection hold split boxes',
    steps: [
      [
        'Locate the PO',
        'Open **Purchase orders**. Use **Receiving** for an open or partly received order. For a completed order, choose **Orders** and search for its PO number.',
      ],
      [
        'Match the receiver',
        'Compare the number and slip in **Receipt history**. In the **Receiver** list just below, choose a specific receiver and slip. With multiple deliveries, select **All receivers** to include every one.',
      ],
      [
        'Check the scope',
        'The original receipt price can differ from a later PO revision. Review movements for the receiver separately from the current PO line balance, which includes other receipts on that line. Freight, tax and delivered totals shown for the original order cover the whole PO. Avoid adding the same charges again for each delivery.',
      ],
      [
        'Create the document',
        'Use **Print receiver** or **Print all receivers** for paper. Choose **Export Excel** beside the print button for a workbook. Check the receiver number on the result. The separate order-level export covers the saved PO and its history.',
      ],
      [
        'Label the boxes',
        'Choose one Receiver and **Box labels**. Keep **Stores** separate from **Inspection hold**. For 5 EA in two boxes, enter 3 and add the remaining 2. Each destination must balance exactly. Where available, choose **Save label set** and **Print saved labels** before **Print labels**. Replace outdated copies. Check current inventory separately.',
      ],
    ],
    outcome:
      'You can match a specific delivery to the receiver, its later movements and the current line balance.',
    related: ['box-labels', 'po-receive', 'po-inspect', 'supplier-credit', 'export-excel'],
  },
  {
    id: 'box-labels',
    page: 'purchase-orders',
    title: 'Print receiving labels for boxes',
    summary:
      'Separate usable and inspection quantities, even when a Receiver covers several boxes.',
    terms:
      'check a box label reference lookup stale recount replace outdated labels label boxes for inspection hold print shop floor warehouse receiving labels carton stores physical count cut sheet packing slip split delivery',
    steps: [
      [
        'Match the receipt',
        'Under **Purchasing → Purchase orders**, open the PO. In **Receiver documents**, choose the Receiver and packing slip on the delivery. Select **Box labels**. All receivers cannot share one set of labels.',
      ],
      [
        'Separate the destinations',
        'Compare each physical count with the preview. Five pieces released to **Stores** and two still held need two separate labels. Corrected and returned quantities are left out. Labels describe the receipt. Check the boxes again if the stock has since moved.',
      ],
      [
        'Divide the boxes',
        'For five pieces in two boxes, enter **2** for the first and choose **Add box** under **Stores**. Check the remaining **3**. Use stock units. Printing is available only when the box counts match each destination exactly.',
      ],
      [
        'Print or save',
        'Where available, Receiving chooses **Save label set**. Select **Print saved labels** to review the box references. Choose **Print labels**, then your printer or **Save as PDF**. Cut along the borders. Check for existing labels before printing another copy.',
      ],
      [
        'Check a box label',
        'Open the printed PO. In **Check a box label**, type the box reference, such as B93-7-1, and choose **Check label**. Compare the part, count and destination. If the Receiver changed, set the box aside. Refresh, recount each destination and save a new set. The old reference stays in Receiver reviews and Excel. A label cannot release material.',
      ],
    ],
    outcome:
      'Each box has the matching part number, quantity, destination, PO, Receiver and packing slip. Held stock stays clearly marked for inspection.',
    related: ['receiver-documents', 'po-receive', 'po-inspect', 'po-correct'],
  },
  {
    id: 'po-inspect',
    page: 'purchase-orders',
    title: 'Hold for inspection and release the good pieces',
    summary: 'Move accepted material into usable stock and leave questionable pieces on hold.',
    terms:
      'hold for inspection quality sample approved plan lot disposition accept pass approve good material quarantine release usable receiving reject remaining zero',
    steps: [
      [
        'Keep the delivery separate',
        'On the practice PO, choose **Receive**. Check the slip, date and stock quantity. Select **Hold for inspection** and choose **Receive into inspection**. Confirm the new amount in **Inspection**.',
      ],
      [
        'Identify the batch',
        'Open **Purchase orders → Receiving**. Select the PO and find the held quantity below the line. Match the receiver number and packing slip to the items inspected.',
      ],
      [
        'Record the lot decision',
        'Where available, choose **Record inspection**. For a sample of 5 from 20, enter the lot, approved plan, lot quantity, sample and result. Enter only the quantities authorized for release or rejection. With 12 approved and 2 rejected, 6 are undecided. All 20 stay held until a movement posts. Use the same lot name to review its remaining count.',
      ],
      [
        'Release the accepted count',
        'Choose **Release** beside that receiver. Check the **Inspection date** and enter only the good pieces in **Quantity from inspection**. For 8 good pieces out of 10 held, enter 8. Choose **Release to stock**.',
      ],
      [
        'Check the balance',
        'Confirm 8 usable and 2 still in inspection. **Remaining** can be zero even while the order says **Partly received**. The two pieces are here and still need a decision. Leave them on hold until you know their disposition.',
      ],
    ],
    outcome:
      'Only the accepted quantity becomes usable. The remaining hold is still traceable to the original receiver.',
    related: ['po-return', 'po-correct', 'po-receive'],
  },
  {
    id: 'po-correct',
    page: 'purchase-orders',
    title: 'Correct a wrong count on a held receiver',
    summary: 'If only 8 arrived but you entered 10, subtract 2 from the inspection receipt.',
    terms:
      'wrong count correct receiver quantity typo miscount mistake overcount undo reverse reopen short shipment entered too many',
    steps: [
      [
        'Confirm the discrepancy',
        'Compare the slip and physical count with **Receipt history**. Use **Correct** only for a recording error while material is still held. If all 10 arrived and 2 were defective, follow the return steps instead.',
      ],
      [
        'Locate the hold',
        'In **Purchase orders → Receiving**, find the practice PO and match the part, receiver and slip. Choose **Correct** beside the hold. Check the inspection date.',
      ],
      [
        'Subtract the overstatement',
        'Enter the positive difference in **Quantity to subtract**. For a recorded count of 10 and an actual count of 8, enter 2. Give the reason, then choose **Correct receipt**.',
      ],
      [
        'Refer a blocked count',
        'If the material has moved or been billed, choose the original Receiver in **Receiver documents**. Use **Refer count** to record the actual arrival and the blocker. For 10 recorded and 9 counted, check the proposed change of −1. The referral leaves stock unchanged.',
      ],
      [
        'Check other orders for this part',
        'Open **Receiver reviews** with the receiving lead. The saved case shows movements on this PO and known postings for this part on other POs. Compare each Receiver, date and stock unit. Check any uncertain sequence, missing history, use and billing in pc/MRP before a correction.',
      ],
      [
        'Check what reopened',
        'For a 10-piece order, expect 8 in **Inspection** and 2 **Remaining**. Check the correction in **Receipt history**. This action creates no supplier debit.',
      ],
    ],
    outcome: 'The order shows what actually arrived and how much is still due.',
    warning:
      'Only an eligible partial correction is supported. Stop if the receipt has been posted, billed, moved or superseded, or if a physical count intervened. Ask the receiving lead to reconcile it in pc/MRP. Never invent a return to force a correction.',
    related: ['po-return', 'po-inspect', 'po-delivery'],
  },
  {
    id: 'po-return',
    page: 'purchase-orders',
    revision: {
      number: 2,
      step: 'Check pickup and the debit separately',
      note: 'A return, a carrier pickup and a supplier credit require separate evidence.',
    },
    title: 'Received 10 and rejected 2? Return the two faulty pieces',
    summary:
      'All 10 arrived, so 0 remain due on the original PO. The other 8 become usable only after release.',
    terms:
      'received ten rejected two bad damaged defective reject failed inspection problem 10 parts 2 bad debit return to vendor 8 usable short missing quantity reorder',
    steps: [
      [
        'Decide what happened',
        'All 10 pieces arrived and 2 failed inspection. Use **Return to vendor** when the two held pieces actually go back. **Correct** applies only if the count was wrong, such as recording 10 when only 8 arrived.',
      ],
      [
        'Set aside the two',
        'On the practice PO under **Receiving**, verify the receiver and slip. If all 10 are in inspection, **Release** 8 to stock. Check that 2 remain on hold. If all 10 already went into usable stock, stop and ask the receiving lead to check the stock movement.',
      ],
      [
        'Check pickup and the debit separately',
        'When the two leave, choose **Return to vendor** on their Receiver. Enter 2 in **Quantity from inspection**, the inspection date and a reason. Confirm **Return to vendor**. Match the debit to the Receiver and slip. Shipping checks the carrier receipt. A debit confirms neither pickup nor payment.',
      ],
      [
        'Keep carrier evidence',
        'After Shipping confirms handoff, choose **Record pickup** on the debit. Enter the carrier, receipt or tracking reference, pickup date and quantity. A partial pickup leaves the rest awaiting proof. This entry schedules no shipment.',
      ],
      [
        'Read the original PO',
        'After release, expect 8 usable, 2 returned, 0 in inspection and 0 remaining. If you return 2 first, 8 stay on Hold and 0 are usable. Either way, the return leaves 0 due on the original line.',
      ],
      [
        'Follow up with the supplier',
        'Open **Credit expected**. An approver records the confirmed credit or no-charge agreement. The buyer checks for a separate replacement PO. Link accepted units on that PO only once. The agreement itself adds no stock.',
      ],
    ],
    outcome:
      'The shortfall is visible without doubling the original PO balance. The debit stays open for a supplier response.',
    related: ['supplier-credit', 'po-correct', 'po-inspect', 'buyer-report'],
  },
  {
    id: 'supplier-credit',
    page: 'purchase-orders',
    title: 'Track a supplier credit or reorder returned parts',
    summary: 'Resolve Credit expected with evidence and keep a paid replacement separate.',
    terms:
      'supplier credit expected credit memo debit note refund vendor response follow-up owner due date unanswered no charge replacement agreement paid buy reorder returned parts resolve close reminder replacements link delivery allocate split packing slip',
    steps: [
      [
        'Find the debit',
        'Under **Purchase orders → Credit expected**, select the PO. Match the debit, Receiver, part, quantity and return reason. Use **Assign follow-up** to record the buyer and due date while waiting.',
      ],
      [
        'Record confirmed terms',
        'An approver chooses **Record supplier response**. Enter the **Quantity covered**. For **Credit received**, fill in **Supplier credit reference**. For **No-charge replacement agreed**, enter the **Agreement reference**. Record each reply separately. If 4 were returned, 2 credited and 1 promised as a no-charge replacement, 1 still needs a reply. If the quantity field is unavailable, only record a whole-debit response.',
      ],
      [
        'Track a free replacement',
        'Open **Purchase orders → Replacements**. Search for the agreement reference or debit. Each agreement shows its own quantity due. It adds no incoming stock and leaves the original PO closed for the returned pieces.',
      ],
      [
        'Link a verified delivery',
        'On the separate zero-price order, check that the PO or quote reference matches the agreement. Once the shipment is received and inspected, choose **Link delivery** on the original debit. Select a recent shipment under **Matching deliveries** or enter the replacement PO, Receiver and packing slip. Confirm the accepted quantity and choose **Link verified delivery**. This links the receipt without receiving it again. If one of two pieces arrived, one stays on the list.',
      ],
      [
        'Split a shared delivery',
        'For 5 accepted pieces covering two debits, assign 2 and 3 under **Assign to this debit**. If you assigned only 1 to the first debit, link 3 to the second, then open the first and use **Check delivery** on the same Receiver. Assign the last 1 and confirm 0 unassigned. Check earlier links and the supplier agreement before each step.',
      ],
      [
        'Buy a replacement only if needed',
        'If the supplier will charge for another delivery, check **Open replacement** first. Use **Create replacement draft** on the debit, or **Create new replacement draft** after cancelling a draft that was never issued. The old draft stays linked. With 2 short and 5 per pack, one pack adds 3 extra. Check the quantity, charges and dates before submitting for approval.',
      ],
      [
        'Reconcile both records',
        'A paid replacement draft leaves the credit reminder open. Check the linked order number and its receipt independently. Pass the actual credit documentation to accounting. Recording the reference here leaves accounting unchanged.',
      ],
    ],
    outcome:
      'The original debit retains its supporting reference. Any paid reorder has a separate approval and receiving history.',
    related: ['po-return', 'po-draft', 'po-approve', 'purchase-permissions'],
  },
  {
    id: 'buyer-report',
    page: 'purchase-orders',
    title: 'Find late purchase orders in the Buyer report',
    summary: 'Follow up on overdue or partial lines from the last pc/MRP snapshot.',
    terms:
      'buyer report late purchase orders overdue expected date open undated no date vendor supplier follow up partial history excluded print excel',
    steps: [
      [
        'Check the source',
        'Open **Purchasing → Purchase orders → Buyer report**. Check the pc/MRP snapshot date. Use **Orders** for Companion drafts and approvals. To find an older order, enter its PO number in Orders and choose **Search PO history**. This opens **History**, including closed lines in the snapshot.',
      ],
      [
        'Choose the question',
        'Use **Late** for overdue lines, **No date** for missing dates, **Partial** for incomplete deliveries or **Open** for outstanding supply. Check **History** for prior activity and **Excluded** for lines left out of open supply.',
      ],
      [
        'Narrow the list',
        'Search by PO, part, supplier or terms. Click a supplier name to limit the list to that supplier. Check the part number, promised date and outstanding stock units. Cost is per order unit. Verify any missing currency before comparing amounts.',
      ],
      [
        'Prepare the follow-up',
        'Scroll for more lines or choose **More lines**. If a page fails, choose **Retry loading lines**. Check any date warning against the PO before contacting a supplier. **Print report** and **Export Excel** use the filtered result. Narrow large reports first.',
      ],
    ],
    outcome:
      'You have a focused follow-up list with the source date and the quantity still outstanding for each line.',
    related: ['supplier-delivery', 'po-receive', 'po-change', 'export-excel'],
  },
  {
    id: 'supplier-delivery',
    page: 'purchase-orders',
    title: 'Check how often suppliers deliver on time',
    summary:
      'Compare supplier delivery reliability, then check individual PO lines behind each result.',
    terms:
      'on time vendor supplier delivery performance reliability scorecard percentage on time delivery rate past due arrived late missing dates check data due before PO receipt before PO original schedule',
    steps: [
      [
        'Choose a period',
        'Open **Purchasing → Purchase orders → Buyer report → Supplier delivery**. Start with the last 90 days, choose **All dates** or set both ends of the range. A date filter uses the current required date and leaves out undated lines. The last source update appears below the table.',
      ],
      [
        'Read the rate',
        'For each PO line received in full, compare the last receipt with the current due date. If two arrived on time and one arrived late, that is **66.7%**. An overdue open line, a short closure and a missing date do not change the percentage. A dash means there were no lines to score. Inspection results are tracked separately.',
      ],
      [
        'Check the evidence',
        'Select a supplier or a count such as **Overdue**. Compare the original and current dates and check the quantities in PO units. **Check data** includes missing or conflicting dates. A deadline or receipt before the PO date cannot establish delivery performance. The open balance still needs follow-up.',
      ],
      [
        'Share the result',
        'Choose **Export Excel** or **Print report** for the current selection. Use **Back to suppliers** to return to the same place in the summary. The supplier totals and line detail are separate views.',
      ],
    ],
    outcome:
      'You can distinguish a late delivery from an open balance and trace each result to a PO and item.',
    related: ['buyer-report', 'receiver-documents', 'po-change', 'export-excel'],
  },
];
