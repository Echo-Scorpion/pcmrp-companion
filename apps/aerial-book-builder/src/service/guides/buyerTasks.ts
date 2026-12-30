import type { Guide } from './guide';

export const buyerTasks = [
  {
    id: 'buyer-task-substitute',
    page: 'purchase-orders',
    title: 'Review a PO reduction as a temporary substitute',
    summary:
      'Check whose decision you are covering, which build would run short and when to send the proposal back.',
    terms:
      'PO3 PO4 PO5 assign substitute delegate delegation backup approver covering leave absent through end of day temporary approval assigned to you posting readiness amendment not enabled demand impact reduce balance send back',
    steps: [
      [
        'Find the assignment',
        'In **Purchase orders → Awaiting approval**, match the PO and supplier. Under **Assigned to you**, check who asked for cover and the last day. An expired assignment needs a fresh review by an eligible approver.',
      ],
      [
        'Check what you can decide',
        'Choose **Posting readiness**. Here **Amendment** says **Not enabled** because this connection is **Approval only**. Decisions stay in Companion. **Practice only** reaches an isolated copy. If the destination is unverified, refresh the check. Close it and compare the proposed quantities, prices, freight and total with your authority.',
      ],
      [
        'Compare the open balances',
        'The buyer proposes 7 EA instead of 10. Four have already arrived. Choose **Review demand impact** to see the remaining quantity drop from 6 to 3 EA. Find the sales order, build and due date. **Short 0 → 2 EA** means the later build would lose two pieces.',
      ],
      [
        'Return the problem to the buyer',
        'Close the review. Check **I am deciding as the named substitute** only if the assignment is yours and current. Choose **Return for changes**, explain which build needs the parts and confirm **Return for changes**. Here SO-2 needs two more by January 6.',
      ],
      [
        'Verify the decision',
        'Open **History** on this order. Look for **Returned for changes**. The buyer can now revise the draft. A return for changes leaves the issued PO and earlier receipts intact.',
      ],
    ],
    outcome:
      'The proposal goes back to the buyer. Four pieces remain received and six remain open.',
    tip: 'Arranging cover yourself? Choose **Assign substitute**, pick a **Qualified substitute**, enter **Through end of day** and give a reason. The assignment covers one proposal through that shop day. Both approvers need independent authority. Use **Withdraw substitute** if cover ends early.',
    warning:
      'If the plan is stale, recheck the source. If a fully received line reopens or no reliable comparison is available, check the entire amendment against demand separately. Never treat a missing comparison as zero shortage.',
    related: [
      'po-approve',
      'purchase-permissions',
      'po-change',
      'buyer-task-split-impact',
      'po-delivery',
    ],
  },
  {
    id: 'buyer-task-split-impact',
    page: 'purchase-orders',
    title: 'Compare a late split delivery with cancelling the balance',
    summary:
      'See why four pieces could be late while all ten would be missing if you cancelled. Choose which dates Planning should use.',
    terms:
      'PO5 PO7 cancel cancellation request review delivery impact split shipment proposal accepted schedule accept dates for Planning restore imported dates supplier changed promise late at risk shortage remaining demand',
    steps: [
      [
        'Start with a saved promise',
        'Find the issued PO in **Orders**. Check the line, supplier reference and open balance. Here the build needs ten by January 6. The supplier promises six on January 5 and four on January 8. Saving a confirmation alone leaves Planning on its previous dates.',
      ],
      [
        'Preview cancellation',
        'On this open PO choose **Request cancellation**. In **Demand impact**, compare the current and proposed open quantities. The balance would fall from 10 EA to zero and SO-2 would be short all ten. Choose **Close impact review** to leave the request unsent.',
      ],
      [
        'Check the same build against the split',
        'Choose **Review delivery impact**. Match the reference, part, sales order and due date. **Short 0 → 0 EA** means all ten are covered. **At risk 0 → 4 EA** means four allocated pieces could miss the build. Follow up on the four late pieces.',
      ],
      [
        'Decide which dates to plan against',
        'If you have approval authority, the source is current and the dates are correct, check the review box and choose **Accept dates for Planning**. Verify **Accepted for Planning**, the name and date. Close the review without accepting if the proposal still needs work.',
      ],
      [
        'Handle a later change',
        'Review any revised proposal against the last accepted dates. To remove the accepted schedule, open **Restore imported dates**, enter the reason and choose **Remove accepted dates**. This restores imported timing for the order and keeps the supplier confirmation.',
      ],
    ],
    outcome:
      'Planning can use the two dates for the same ten open pieces. The original requested date and PO quantity stay in place.',
    warning:
      'Check the remaining balance after a receipt or correction. If the imported PO or open quantities no longer match, verify the dates again. A proposal or an accepted schedule adds no stock.',
    related: ['split-promise', 'delivery-risk', 'po-change', 'buyer-task-substitute'],
  },
  {
    id: 'buyer-task-blanket-forecast',
    page: 'purchase-orders',
    title: 'Check what could expire unused on a blanket agreement',
    summary:
      'Compare remaining capacity with dated needs, pack sizes and demand that falls after the agreement ends.',
    terms:
      'PO2 PO6 forecast demand blanket balance expires expiry run out unused remaining reserved issued free pack cost price per piece release through uncovered undated needs',
    steps: [
      [
        'Read the available balance',
        'Choose **Purchase orders → Agreements** and match the contract and part. The agreement allows 100 EA. Issued releases used 70 and pending releases reserve another 20. That leaves 10 EA available. Use **View releases** to investigate a reservation.',
      ],
      [
        'Check the buying unit',
        'On the order line, 20 boxes of five make up the 100 EA limit. Each box costs 21.75 USD, or 4.35 USD per piece. The remaining 10 EA allow two whole boxes. Keep the quoted pack and price intact if a draft flags a precision problem.',
      ],
      [
        'Check demand through expiry',
        'Choose **Forecast demand**. Compare the free quantity with **Needed by expiry**. Eight pieces are needed by January 3, leaving two that could expire unused. That estimate uses pieces. Check whole boxes and lead time before deciding what to release.',
      ],
      [
        'Separate later and undated needs',
        'Read **After expiry**. Five more pieces are needed from January 15, after this agreement ends. Check future coverage or renewal. The two pieces **Without a need date** are a separate requirement excluded from the estimate. Confirm their dates before relying on the balance.',
      ],
    ],
    outcome:
      'You can explain why ten free pieces today may still leave a later build uncovered. Opening the forecast creates no draft, release or incoming supply.',
    tip: 'If you see **Runs out**, compare that date with the next build. Check any amount **over available quantity** before promising a release.',
    related: ['po-blanket', 'po-precision', 'quote-cost', 'buyer-task-split-impact'],
  },
  {
    id: 'buyer-task-order-trace',
    page: 'purchase-orders',
    title: 'Trace an earlier PO from the quoted reply to two Receivers',
    summary:
      'Match the original price reference, later amendment and both deliveries. Find the debit that still needs a supplier response.',
    terms:
      'PO1 PO18 trace commitment prior revision RFQ history historical original quote supplier reply receiver number purchase order search selected order slip amendment verified posting open debit awaiting supplier response',
    steps: [
      [
        'Confirm the selected order',
        'In **Purchase orders → Orders**, search by PO number. Wait for the result and match the heading and supplier before opening **Trace commitment**. If a different search hides the PO, check **Awaiting supplier confirmation** and **Freight to review**. Save any edits you need to keep.',
      ],
      [
        'Open the issue you need',
        'Choose **Open revision 4** in this example. In the saved revision, expand **Trace commitment** again. **Selected revision 4** marks the original issue. Read **Before** and **After** against that selection. Use **Print historical PO** only when you need the retained copy.',
      ],
      [
        'Compare the saved supplier reply',
        'On the selected event choose **RFQ 103 · reply 1**. The request was for 19 EA and the PO line contains 20 EA in whole boxes. The current supplier reply is 2. Revision 4 keeps reply 1 and the original reference.',
      ],
      [
        'Follow both deliveries',
        'Match **Receiver 000117**, the slip and 10 EA into Hold. Choose **More events** when available. Find **Amendment posted**, then **Receiver 000119** for 5 EA into Stores against issue revision 14. A receipt into Hold still needs a disposition.',
      ],
      [
        'Read what remains open today',
        'Return to the top of the trace. Check **Last verified posting**, open quantity, holds and any debit awaiting a supplier response. These are current obligations, even when the selected revision is older. Debit 000984 still needs follow-up.',
      ],
    ],
    outcome:
      'Both deliveries are tied to their issued terms. You can identify the open debit without changing the saved order or assuming a payment.',
    warning:
      'If a posting is uncertain, check the original action on that order. Do not submit it again. A later supplier response alone does not confirm payment.',
    related: ['order-filters', 'po-change', 'po-delivery', 'receiver-documents', 'supplier-credit'],
  },
] as const satisfies readonly Guide[];

export const buyerTasksCaptions = {
  'buyer-task-substitute': [
    'Open Awaiting approval to find the proposal you have been asked to review.',
    'Check Assigned to you, the reviewer and the last day of cover. This assignment ends December 25.',
    'Open Posting readiness before deciding what approval can do.',
    'Approval only keeps the decision in Companion. It cannot change the issued PO.',
    'Check Amendment. Not enabled means this connection cannot post that change. Press Esc to return.',
    'Read across the Stock row. The buyer proposes seven pieces on an order originally issued for ten.',
    'Choose Review demand impact to check what would happen to the six pieces still open.',
    'Four already arrived. Reducing the open balance from six to three leaves SO-2 short by two. Press Esc.',
    'Acknowledge the assignment only if you are the named substitute and the dates are current.',
    'Choose Return for changes so the buyer can protect the build.',
    'Give the buyer a specific quantity, sales order and due date.',
    'Confirm Return for changes. The issued PO and receipts stay in place.',
    'Open History to verify the decision on this order.',
    'Returned for changes confirms the proposal went back to the buyer.',
  ],
  'buyer-task-split-impact': [
    'The build needs ten by January 6. Six are promised on January 5 and four on January 8.',
    'Choose Request cancellation to review what closing the whole balance would do.',
    'Cancelling drops ten open pieces to zero. SO-2 would be short all ten.',
    'Close the review without sending a cancellation request.',
    'Now choose Review delivery impact to compare the saved split with the current plan.',
    'The split covers all ten. Four are at risk because they arrive after the build needs them.',
    'If authorized, confirm that you reviewed the dates and affected demand.',
    'Choose Accept dates for Planning to use this timing on the existing open quantity.',
    'Verify Accepted for Planning and the reviewer. Follow up on the four late pieces.',
  ],
  'buyer-task-blanket-forecast': [
    'Choose Agreements and check the contract reference.',
    'Of 100 pieces, 70 have been issued and 20 are reserved. Ten are available to release.',
    'A box holds five and costs 21.75 USD. That is 4.35 USD per piece. Ten pieces allow two boxes.',
    'Open Forecast demand to compare the free balance with upcoming needs.',
    'Eight pieces are needed by January 3, the last day of the agreement.',
    'Two pieces could expire unused. Check whole boxes before planning a release.',
    'Five more are needed from January 15. Check coverage beyond the agreement.',
    'These two undated pieces are separate. Confirm their dates before relying on the forecast.',
  ],
  'buyer-task-order-trace': [
    'Enter PO number 002071 in the search box and wait for the results.',
    'Match the selected result to the PO heading and supplier, North Supply.',
    'Open Trace commitment to see the saved events on this order.',
    'Open revision 4, the original issue in this example.',
    'Expand Trace commitment in the saved revision. Events are labelled before, at or after that issue.',
    'Choose RFQ 103 on the selected issue to check which supplier reply it used.',
    'The buyer requested 19 EA. The PO line has 20. Reply 2 is current, but this issue keeps reply 1.',
    'Receiver 000117 brought ten pieces into Hold after the original issue.',
    'Choose More events to follow the rest of the order.',
    'Locate the posted amendment. It separates the two deliveries.',
    'Receiver 000119 brought five into Stores against the amended terms at revision 14.',
    'Read the latest commitments. Debit 000984 still needs a supplier response. Payment is a separate check.',
  ],
} as const satisfies Record<(typeof buyerTasks)[number]['id'], readonly string[]>;
