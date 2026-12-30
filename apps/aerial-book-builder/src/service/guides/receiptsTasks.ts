import type { Guide } from './guide';

export const receiptsTasks = [
  // PO8 and PO9
  {
    id: 'receipts-task-short-delivery',
    page: 'purchase-orders',
    title: 'Check a short delivery after a missing reply',
    summary:
      'The slip says 10, the box contains 9 and the screen stops responding. Find the original receipt and its freight.',
    terms:
      'short shipment box short less than packing slip physical count discrepancy shortage lost reply timeout check order posted twice double charge second shipment partial freight',
    steps: [
      [
        'Count in the unit on the screen',
        'Open the numbered PO in **Purchase orders** and choose **Receive** beside the part. Match the supplier, packing slip and date. Enter the physical count under **Quantity received**. Convert boxes to the stock unit shown. Enter **Slip quantity** separately, or leave it blank if unknown.',
      ],
      [
        'Check the difference and the destination',
        'With 12 open, 9 counted and 10 on the slip, report 1 short to the buyer. The 3 still open already include that piece. Check **Freight this delivery** and the destination. Use Stores only for accepted pieces. If inspection is required and Hold is unavailable, stop and check with Receiving.',
      ],
      [
        'Recover the original receipt',
        'If the reply goes missing, keep the slip and count together. Choose **Check order**. It looks up the original attempt. Match the Receiver, slip and quantity in **Receipt history**. If the result is still uncertain, leave it for verification. Never enter a second receipt to test the connection.',
      ],
      [
        'Check the next shipment',
        'The first delivery used the approved $8. For the next arrival, check **Assigned** and **Remaining**. The amount for this delivery starts at $0. A genuine extra cost needs a reason and approval. Cancel the preview if the next box has not arrived.',
      ],
    ],
    outcome:
      'One Receiver accounts for 9 pieces. The buyer can follow up on the shortage and 3 remain open.',
    warning:
      'The example uses practice data. Confirm the approved workplace procedure for freight and invoice differences. A receipt cannot confirm payment.',
    related: ['po-receive', 'freight-compare', 'po-delivery', 'receipts-task-label-recount'],
  },
  // PO11 and PO15
  {
    id: 'receipts-task-label-recount',
    page: 'purchase-orders',
    title: 'Recount a delivery with a stale label',
    summary:
      'Trace a printed box back to its Receiver when a newer receipt prevents a count correction.',
    terms:
      'stale outdated sticker printed box reference set aside recount another PO newer receipt correction unavailable wrong arrival quantity intervening movement other orders',
    steps: [
      [
        'Read the reference on the box',
        'Match the PO, part and Receiver. Look for **Check label** on the paper. To see the same reference on a saved set, select the Receiver in **Receiver documents** and choose **Print saved labels**. Cancel the preview to avoid printing another copy.',
      ],
      [
        'Check the label against the current Receiver',
        'On that PO, expand **Check a box label**, enter the whole reference and choose **Check label**. If the result says **Set aside**, separate the box and refresh the PO. An inspection decision or later movement can make a label obsolete. Even a matching label needs a physical check.',
      ],
      [
        'Recount the whole delivery',
        'Compare all boxes and intervening movements with the slip. The first label says 4 pieces. The recorded delivery totals 10. In this example a recount and the original receiving notes confirm only 9 ever arrived. Do not subtract pieces that were later released or returned.',
      ],
      [
        'Keep the count dispute with its evidence',
        'If a newer receipt blocks **Correct**, select the original Receiver and choose **Refer count**. Enter 9, check the proposed change of −1 and explain what you verified. Save the referral. Under **Receiver reviews**, compare the other PO, Receiver, date and units with the receiving lead.',
      ],
    ],
    outcome:
      'The original 10 remain recorded until an authorized correction. The referral retains the proposed count and the known movements when saved.',
    tip: 'Check missing history, uncertain sequence, use and billing in pc/MRP. Once the count is resolved, recount each destination before saving replacement labels. Keep old labels out of use.',
    related: ['box-labels', 'po-correct', 'receiver-documents', 'receipts-task-lot-pickup'],
  },
  // PO10 and PO12
  {
    id: 'receipts-task-lot-pickup',
    page: 'purchase-orders',
    title: 'Trace a rejected lot through a partial collection',
    summary:
      'Record the inspection decision, check what stays on Hold and match the return to independent shipping evidence.',
    terms:
      'sample result lot disposition failed inspection reject undecided pieces return to vendor shipping handoff tracking partial proof debit unconfirmed physical collection',
    steps: [
      [
        'Record what the plan authorizes',
        'Find the held Receiver and choose **Record inspection**. Match the lot and approved plan revision. Enter the full lot quantity, sample size and actual result. A sample of 5 from 20 does not decide the disposition of all 20.',
      ],
      [
        'Account for all 20 pieces',
        'Enter the quantities authorized for release and rejection. With 12 approved for release and 2 rejected, 6 remain undecided. Confirm authorization and save. All 20 stay on Hold until separate movements post.',
      ],
      [
        'Post the physical return once',
        'When the two rejected pieces leave, choose **Return to vendor** for the right Receiver and approved lot. Check the quantity, date, reason and preview. After posting, verify the debit. This practice PO has 18 on Hold, 0 usable and 0 due. A return keeps the original quantity received. A count correction is for pieces that never arrived.',
      ],
      [
        'Match the partial pickup to Shipping records',
        'Use **Record pickup** only with independent evidence from Shipping. Enter the carrier, receipt or tracking reference, date and documented quantity. If the carrier receipt covers one piece, leave the other awaiting proof. Ask Shipping to check the handoff before taking further action.',
      ],
    ],
    outcome:
      'One piece has pickup evidence and one still needs proof. The supplier reply remains a separate task.',
    warning:
      'A debit alone proves neither collection nor credit. Check an uncertain posting before taking any further action.',
    related: [
      'po-inspect',
      'po-return',
      'receipts-task-label-recount',
      'receipts-task-replacement-split',
    ],
  },
  // PO13 and PO14
  {
    id: 'receipts-task-replacement-split',
    page: 'purchase-orders',
    title: 'Finish a partial credit and assign the last replacement unit',
    summary:
      'Track an unanswered piece and use the same replacement Receiver again after another debit took part of the delivery.',
    terms:
      'mixed supplier reply partial credit memo promised replacement unanswered follow-up owner due date shared shipment unassigned remainder last piece same agreement two debits allocate balance',
    steps: [
      [
        'Separate the two balances',
        'Open the original PO under **Credit expected**. Of 4 returned, the supplier credited 1 and promised 2 replacements. One piece still needs a reply. Separately, 1 of the 2 promised pieces has already been linked, so 1 replacement is still due.',
      ],
      [
        'Assign the unanswered piece',
        'Choose **Assign follow-up** to record the buyer and due date. When the supplier replies, an approver uses **Record supplier response**. Check **Quantity covered** and enter the new credit reference for the last unanswered piece. This records the reply only. Accounting verifies settlement separately.',
      ],
      [
        'Check both debits against one delivery',
        'In **Replacements**, choose **Link delivery** on the original debit. Match the agreement, supplier, part and stock unit on the separate zero-price PO. Select the verified Receiver or enter its details and choose **Check delivery**. Of 5 accepted, this debit already used 1 and another used 3.',
      ],
      [
        'Assign just the remainder',
        'Enter 1 under **Assign to this debit**. Confirm 0 unassigned and 0 still due before choosing **Link verified delivery**. Expand the delivery total to see all three allocations. If another buyer changed the balance, check the Receiver again and use the new figures.',
      ],
    ],
    outcome:
      'The 1, 3 and 1 allocations account for all 5 pieces. The two one-piece links have different revisions. Linking never receives stock again.',
    warning:
      'If a reply is missing, refresh the PO and check the recorded references and balances before attempting another link.',
    related: [
      'supplier-credit',
      'replacements',
      'receipts-task-lot-pickup',
      'receipts-task-short-delivery',
    ],
  },
] as const satisfies readonly Guide[];

export const receiptsTasksCaptions = {
  'receipts-task-short-delivery': [
    'Choose Receive on the correct part. This practice order has 12 pieces open.',
    'Match the packing slip and delivery date to this shipment.',
    'Count the actual pieces. Enter 9 in the stock unit shown.',
    'The supplier lists 10 on the slip. Enter that count separately.',
    'Tell the buyer 1 is short. The 3 still open already include it.',
    'This delivery uses the full $8 freight allowance. Check the destination too.',
    'These 9 pieces are accepted for Stores. Submit the receipt once.',
    'The reply went missing. Keep the original details and do not post again.',
    'Check order looks up that same attempt without sending a second receipt.',
    'Match Receiver 000117 to the slip. Nine pieces were recorded.',
    'Open Receipt history. This PO has one posted receipt.',
    'Check the same Receiver and slip. The destination was Stores and the freight was $8.',
    'Open the next receipt as a preview. Only 3 pieces remain open.',
    'The first shipment used the $8. This delivery starts at $0. Extra freight needs approval.',
    'Cancel the preview. Wait for the next shipment before receiving anything else.',
  ],
  'receipts-task-label-recount': [
    'Print saved labels opens a preview of the label set saved for this Receiver.',
    'On the first box, find Check label and the full reference B93-7-1. This label says 4 pieces.',
    'Cancel the preview. No second copy is needed.',
    'An inspector has since reviewed the lot. Open the label check on the PO printed on the box.',
    'Enter the entire reference from the paper label.',
    'Check label reads the current Receiver again.',
    'Set this box aside. The saved set needs a recount before anyone replaces its labels.',
    'Refresh the order to see what has changed.',
    'A newer receipt for this part blocks a direct correction.',
    'Choose Refer count for the original Receiver after checking all the boxes.',
    'The receiving notes and recount confirm 9 arrived. The recorded count was 10.',
    'Check the proposed change of minus 1. Record what you checked and why correction is blocked.',
    'Save the case for the receiving lead. The stock count stays unchanged.',
    'Open Receiver reviews to see the evidence saved with the referral.',
    'Check the other PO and Receiver. Confirm sequence, units and any billing in pc/MRP.',
  ],
  'receipts-task-lot-pickup': [
    'Choose Record inspection for the held Receiver. All 20 pieces are still unavailable.',
    'Enter the lot and approved plan. The inspector sampled 5 of the 20 pieces.',
    'Record the inspection result. The sample alone cannot release the whole lot.',
    'The approved decision allows 12 for release and rejects 2.',
    'Check the 6 undecided pieces. They must stay on Hold.',
    'Confirm authorization and save the inspection decision.',
    'All 20 are still on Hold. Release and return are separate movements.',
    'When the 2 rejected pieces leave, choose Return to vendor on this Receiver.',
    'Check the lot, quantity and reason. The preview leaves 18 on Hold and 0 due.',
    'Post the return once in practice. These pieces stay closed on the original PO.',
    'The return created a debit. Shipping still needs independent pickup evidence.',
    'Choose Record pickup after checking the carrier receipt with Shipping.',
    'This carrier receipt covers just 1 piece. Enter the carrier, reference, date and quantity.',
    'Save the evidence. This action does not arrange another shipment.',
    'One piece still needs pickup proof. Follow up with Shipping before taking further action.',
  ],
  'receipts-task-replacement-split': [
    'Of 4 returned, 1 was credited and 2 promised for replacement. One still needs a supplier reply.',
    'Assign a buyer to follow up on the unanswered piece.',
    'Enter the owner and the date for the next check.',
    'Save the assignment. The supplier response remains open.',
    'A new credit has arrived. An approver records the supplier response.',
    'Check the quantity covered and enter the new reference for just 1 piece.',
    'Save the credit reference. Accounting still needs to verify settlement.',
    'All 4 pieces now have replies. One promised replacement is still due.',
    'Open Link delivery to check the separate zero-price PO.',
    'Choose the verified Receiver. Match the packing slip and agreement.',
    'Five were accepted. This debit used 1 and another used 3, leaving 1 unassigned.',
    'Assign only the last piece to this agreement.',
    'Check both balances. Nothing will remain unassigned or due.',
    'Link the verified piece. It was already received into stock.',
    'Expand the delivery total to check where the 5 pieces went.',
    'The two one-piece links have different revisions. Together with the other 3, they account for all 5.',
  ],
} as const satisfies Record<(typeof receiptsTasks)[number]['id'], readonly string[]>;
