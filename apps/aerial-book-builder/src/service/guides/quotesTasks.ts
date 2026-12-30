import type { Guide } from './guide';

export const quotesTasks = [
  {
    id: 'quotes-task-revision',
    page: 'quotes',
    title: 'Check a supplier’s drawing revision against the RFQ',
    summary:
      'Record the approved reference for each recipient and catch a price for an older drawing.',
    terms:
      'wrong drawing revision check specification award blocked document number approved reference quoted revision supplier copy build needs response due follow-up owner',
    steps: [
      [
        'Set the deadline and build dates',
        'On a new request, choose the parts and suppliers. Open **Response date, specifications and build needs**. Enter **Response due** and **Follow-up owner** together. Use **Add build date** for each quantity needed by a particular day. Enter stock units. Four due out of seven leaves three undated.',
      ],
      [
        'Check who can receive the reference',
        'Enter the approved document number and revision for the part. Check the named suppliers before selecting **I reviewed this reference**. Review again if you change a recipient. Under **Requests to create**, check the reference beside each part, then save.',
      ],
      [
        'Record the supplier’s actual answer',
        'Choose **Record reply** beside the supplier and part. In **Arrival and specification**, compare the requested revision with the supplier’s document. If you requested BR-01 revision C and the supplier priced B, enter B. Choose **Save reply**.',
      ],
      [
        'Resolve a blocked price',
        '**Check specification · award blocked** keeps that price out of the award. Ask the supplier to quote the requested revision. Use **Edit reply** when the corrected response arrives. If the approved requirement itself changed, prepare a new request.',
      ],
    ],
    outcome:
      'The saved request retains the reviewed reference. You can see which reply needs correction before comparing prices.',
    warning:
      'Check the reference against your approved source. Companion records your review and does not attach a drawing. Supplier copies omit the owner, build schedule and competing prices.',
    related: ['quote', 'quotes-task-follow-up', 'quotes-task-split'],
  },
  {
    id: 'quotes-task-follow-up',
    page: 'quotes',
    title: 'Follow up on supplier replies and record a counteroffer',
    summary:
      'Tell a partial reply from a decline and keep your proposed price separate from the supplier’s offer.',
    terms:
      'overdue unanswered awaiting reply incomplete partial quote declined no bid refused silence missing prices still waiting owes answer follow up deadline owner reply history buyer proposed discount counter offer negotiation pending evidence',
    steps: [
      [
        'Find the unanswered parts',
        'Open the saved RFQ in **Supplier Quotes**. Read the response date and owner. **Incomplete** lists the parts still missing. **Awaiting reply** means the supplier has yet to price any line. **Overdue** flags an open follow-up past its deadline.',
      ],
      [
        'Record a confirmed decline',
        'Choose **History & follow-up** on the right supplier and part, then **Supplier declined**. Check the whole-request box only if the supplier declined every line. Review the parts that will lose their offers. Enter a response reference or call date and choose **Save decline**. Leave unanswered lines open.',
      ],
      [
        'Record your proposed price',
        'Open **History & follow-up** on a current supplier price. Check the reply number, amount and unit. Choose **Buyer counteroffer**, enter the proposal and record how it was made. Choose **Save counteroffer**. The example asks for $11 when the supplier quoted $12.',
      ],
      [
        'Check the pending answer',
        'The supplier’s $12 remains the usable price while the $11 proposal awaits confirmation. Reopen the history to check who recorded each entry and when. Once the supplier responds, use **Edit reply** to record changed terms.',
      ],
    ],
    outcome:
      'The follow-up list separates suppliers who still owe an answer from those who declined. A saved proposal sends no message.',
    related: ['quotes-task-revision', 'quote-replies', 'quotes-task-split'],
  },
  {
    id: 'quotes-task-split',
    page: 'quotes',
    title: 'Split one part’s award between suppliers by need date',
    summary:
      'Compare competing replies across the same batch, spot a late delivery and allocate six units to one supplier and four to another.',
    terms:
      'split award one line divide quantity allocate same part two suppliers uncovered remainder competing replies batch coverage by need date at risk late first build delivery estimate minimum pack surplus',
    steps: [
      [
        'Follow the shared part across requests',
        'Open a saved request and find the part’s **Supplier replies**. The RFQ link under another supplier opens its request from the same batch. Confirm the stock unit, quantity and drawing revision. Use **Related orders** to check for an existing commitment before awarding the part.',
      ],
      [
        'Find the first build at risk',
        'Alongside delivered cost, expand **By need date**. Four brackets are due January 12 and six more January 20. First Supply’s lower price comes with a January 16 arrival, too late for four. Second Supply estimates January 10. A lead-time estimate uses today plus calendar days. Treat unknown and undated quantities separately.',
      ],
      [
        'Divide the requested stock',
        'Leave this part unchecked or clear its selected winner. Choose **Split between suppliers**. Verify both suppliers, RFQ numbers and reply numbers. Allocate six to First Supply and the four needed early to Second Supply. Check **Full quantity allocated**. Minimums and full packs can add stock to one shipment without reducing the other share.',
      ],
      [
        'Confirm both shipments',
        'Enter freight once for each shipment, using zero only if agreed. Check the purchase count, stock, extra units and delivered cost for each side. In this example the six cost $63 delivered and the four cost $53. Choose **Create two draft POs** and check both draft numbers.',
      ],
    ],
    outcome:
      'Two linked drafts cover the same ten brackets. Review the dates and submit each separately. An estimate or draft adds no incoming stock.',
    tip: 'For different winners on different parts, use the individual line checkboxes instead.',
    related: ['multi-quote', 'quote-cost', 'quote-award', 'quotes-task-refresh'],
  },
  {
    id: 'quotes-task-refresh',
    page: 'purchase-orders',
    title: 'Update a split draft after the other PO was issued',
    summary:
      'Review a revised supplier price on the four remaining units while keeping the issued six unchanged.',
    terms:
      'check latest reply use reply 2 revised supplier price changed quote stale expired refresh split draft remaining units second supplier already issued payment terms shipment freight',
    steps: [
      [
        'Record the revised reply',
        'In **Supplier Quotes**, open the second supplier’s original RFQ. Choose **Edit reply** for the part. Enter the actual new price, reference, terms and charges. Confirm the specification and dates before choosing **Save reply**. Skip this step if the reply is already current.',
      ],
      [
        'Open the remaining draft',
        'Choose **Related orders**. Check which order has a PO number and which still says **Draft**. First Supply already has six units on an open PO. Open Second Supply’s four-unit draft. Avoid creating a second award for all ten.',
      ],
      [
        'Review the latest price',
        'Choose **Check latest reply** on the unissued split draft. Compare the reply numbers, payment terms and shipment freight. Four at $10 with a 10% discount cost $36. Add $1.80 tax and $5 confirmed freight for $42.80 delivered. The $17 freight on the full RFQ does not replace the shipment charge.',
      ],
      [
        'Apply and save only this draft',
        'Choose **Use reply 2** in the example, or close the review to leave the draft alone. Check the four units, payment terms, freight and expected date, then **Save draft**. Confirm the new reply number before submitting for approval. If the supplier withdrew payment terms, confirm them before submission.',
      ],
    ],
    outcome:
      'The original four-unit draft now references the reviewed reply. The issued six-unit PO stays unchanged.',
    warning:
      'A different specification, currency, pack or minimum can prevent the update. Ask for a compatible reply. If another revision arrives, check it again before saving or submitting.',
    related: ['quotes-task-split', 'quote-replies', 'po-draft', 'po-approve'],
  },
] as const satisfies readonly Guide[];

export const quotesTasksCaptions = {
  'quotes-task-revision': [
    'With the parts and recipients selected, open Response date, specifications and build needs.',
    'Set the date by which you need replies from these suppliers.',
    'Name the buyer or desk responsible for following up. This stays internal.',
    'Enter the approved document number for this part.',
    'The approved revision is C. Check it against the authorized drawing.',
    'Add a build date to show when some of the stock is needed.',
    'The first build needs brackets by January 12.',
    'Enter four in stock units. The other three have no date yet.',
    'Read both supplier names before confirming that each may receive this reference.',
    'Check the part, document and revision under Requests to create.',
    'Save the reviewed RFQ. Companion does not contact the suppliers.',
    'When Third Supply answers, open Record reply for its bracket.',
    'Record the quoted unit price, even when the drawing needs a closer look.',
    'Copy the document number from the supplier’s answer.',
    'The supplier quoted B. Record that difference even though the RFQ asked for C.',
    'Save the actual reply so the mismatch stays visible.',
    'This price is blocked. Ask for revision C and record a corrected reply when it arrives.',
  ],
  'quotes-task-follow-up': [
    'Open the saved request for brackets and pins.',
    'Read the deadline and owner. First Supply priced only the bracket. Two other suppliers have yet to answer.',
    'Third Supply has now declined. Open History & follow-up beside its bracket.',
    'Choose Supplier declined only after an explicit answer.',
    'This refusal covers both parts. Leave this box clear for a single line.',
    'Record a call date or supplier reference so another buyer can verify the refusal.',
    'Save the decline. No message goes to the supplier.',
    'Two suppliers still need follow-up. The unanswered request remains overdue.',
    'Open First Supply’s history for the bracket it priced.',
    'Check the supplier’s $12 reply and who recorded it.',
    'Choose Buyer counteroffer to record the price you requested.',
    'The buyer asked for $11 per unit. The supplier’s $12 remains in effect.',
    'Record when and how the proposal was made.',
    'Save this proposal separately from the supplier reply.',
    'The $11 proposal awaits confirmation. Use Edit reply only after the supplier changes its offer.',
    'Reopen History & follow-up on the same bracket to verify the saved conversation.',
    'Match the $11 proposal to the $12 supplier reply below it. Check the date and buyer on each entry.',
  ],
  'quotes-task-split': [
    'Open RFQ 24 for Second Supply. The bracket also appears on a separate request in this batch.',
    'Follow First Supply’s RFQ link on the same part to see its original request.',
    'Check Related orders before committing the same requirement twice.',
    'First Supply has the lower delivered cost for all ten brackets. Check when they can arrive.',
    'Open By need date beside the January 16 estimate.',
    'Four are at risk on January 12. The other six are due January 20.',
    'Second Supply estimates January 10, early enough for the first four.',
    'Leave the winner unchecked and choose Split between suppliers for this one part.',
    'Allocate the six later brackets to First Supply.',
    'Enter $3 confirmed freight for that shipment.',
    'Four units remain uncovered. Extra stock from pack rounding would not fill this share.',
    'Allocate the four early brackets to Second Supply.',
    'Enter the $5 freight agreed for this smaller shipment.',
    'Check $63 delivered for six and $53 delivered for four. All ten units are allocated.',
    'Create both drafts together after checking quantities, suppliers and charges.',
    'Check both draft numbers. Each needs a separate review and approval.',
  ],
  'quotes-task-refresh': [
    'First Supply’s six units are already on a PO. Edit Second Supply’s reply on its original RFQ.',
    'The revised gross price is $10 per bracket.',
    'Record the new supplier reference so another buyer can check this revision.',
    'The supplier has changed payment terms from Net 30 to Net 15.',
    'Enter the confirmed 10% discount.',
    'Record 5% tax. Keep the charges for the full RFQ on this reply.',
    'Save the supplier’s revised offer. The four-unit draft still has its previous price.',
    'Open Related orders to see both shares of this requirement.',
    'First Supply has an open PO for six. Leave that order unchanged.',
    'Open Second Supply’s draft for the remaining four units.',
    'Choose Check latest reply to compare the saved terms with the newer offer.',
    'Four discounted units cost $36. With $1.80 tax and $5 shipment freight the total is $42.80.',
    'Use reply 2 to apply these terms to this draft. Closing the review would keep the earlier price.',
    'Check that the order quantity is still four.',
    'Confirm the $5 shipment charge. The full RFQ’s $17 freight stays separate.',
    'Save this draft without issuing an order or changing the other supplier’s PO.',
    'Confirm reply 2 on the saved draft. Review the delivery details before submitting it for approval.',
  ],
} as const satisfies Record<(typeof quotesTasks)[number]['id'], readonly string[]>;
