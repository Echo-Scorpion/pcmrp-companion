import type { Guide } from './guide';

export const purchasingTasks: Guide[] = [
  {
    id: 'whole-quote',
    page: 'quotes',
    title: 'Enter an entire supplier quote at once',
    summary: 'Record several prices on one RFQ, apply common terms and verify the delivered total.',
    terms:
      'record several prices bulk multiple batch all lines one RFQ enter entire supplier response at once whole same request quoted pack discount tax',
    steps: [
      [
        'Choose one supplier',
        'Open the saved RFQ in **Supplier Quotes**. Choose **Enter quote from** beside the supplier’s name. Match the supplier and RFQ number in the dialog to the quotation you received.',
      ],
      [
        'Enter shared terms',
        'Enter the reference, currency, payment terms, lead time and validity date. Enter freight and setup once for the entire offer. If saved lines have different terms, leaving a mixed field alone preserves the original entries.',
      ],
      [
        'Enter each price',
        'Typing a price selects that line. Check **Price basis** before moving on. For a pack, enter the number of stock units it contains and any minimum order in whole packs. Review discounts and tax rates for each line. Include only the lines the supplier priced.',
      ],
      [
        'Confirm unknowns',
        'Leave unknown costs blank. Use **Set blank charges to zero** only after confirming that every remaining blank charge or rate is zero. Check the selected parts and amounts before choosing **Save supplier quote**.',
      ],
      [
        'Check the math',
        'At $30 each, two packs less 10% cost $54. The cable costs $24.50 for 12.25 feet at $2 per foot. With $2.70 tax on the packs and $8 freight, the full delivered total is $89.20. Check the amounts under **Supplier totals**.',
      ],
    ],
    outcome:
      'The RFQ contains the selected replies for this supplier. Open another supplier separately to record a competing quote.',
    tip: 'Use **Record reply** or **Edit reply** on one line if you need to enter just one price.',
    related: ['quote-cost', 'quote-replies', 'quote-award'],
  },
  {
    id: 'quote-cost',
    page: 'quotes',
    title: 'Compare pack prices, freight and the cost of a delivery',
    summary: 'Check why the lowest merchandise total can cost more once shipping is included.',
    terms:
      'lowest total missing delivered total more expensive shipping delivery freight charges landed price cheaper discount price break math conversion mixed currencies surplus each dozen box case',
    steps: [
      [
        'Start with one requested quantity',
        'In **Supplier Quotes**, open a saved RFQ. Compare replies for the same part and stock quantity. Check the quoted currency, validity, lead time and whether the supplier priced a piece or a pack.',
      ],
      [
        'Read the extended price',
        'For 7 pieces, one box of 10 at $30 costs $3 per piece and leaves 3 extra. A second supplier at $4.50 each charges $31.50 for exactly 7. Check any minimum order in purchase units. A minimum of 2 boxes means 20 pieces, even though 7 would cover the job.',
      ],
      [
        'Include shipping before choosing',
        'With one box, $8 shipping and no other charges, the delivered price is $38. With free shipping, the loose pieces cost $31.50. Buying loose saves $6.50. Check the lead time too.',
      ],
      [
        'Resolve a missing delivered total',
        'Check that every requested part has a reply in the same currency from that supplier. Confirm discount and tax rates for each line and a consistent freight and setup amount for the whole offer. Enter zero only when the supplier confirms there is no charge. An unknown charge keeps the delivered total open.',
      ],
      [
        'Check what the comparison covers',
        'The delivered amount adds tax on the discounted lines, then freight and setup once for the offer. **Lowest total** needs comparable, current replies in one currency. A shared delivery charge cannot be split across unrelated lines automatically. Verify any changed quantity break with the supplier.',
      ],
    ],
    outcome:
      'You can explain the extra pieces, merchandise subtotal and additional delivery costs before choosing a supplier.',
    tip: 'The ≈ sign marks a rounded per-piece price. Use the quoted basis and full pack count for the extended amount.',
    related: ['quote-replies', 'quote-award', 'po-charges', 'supplier-terms'],
  },
  {
    id: 'quote-award',
    page: 'quotes',
    title: 'Split an RFQ between competing suppliers',
    summary:
      'Choose the winning supplier for each part and prepare one draft per supplier and currency.',
    terms:
      'award bids split vendors competition competing multiple RFQs lowest totals selected lines best pick offers convert winner chosen reply',
    steps: [
      [
        'Check existing orders',
        'Open the saved RFQ in **Supplier Quotes**. Under **Supplier totals**, use **Related orders** to see whether someone has already started an order from this request. Return to the RFQ.',
      ],
      [
        'Compare each item',
        'Check the quantity, unit, lead time and expiry date. **Partial amount** means some lines lack a reply from this supplier. An expired price can remain in the quoted amount but cannot be selected.',
      ],
      [
        'Choose a supplier per line',
        'Check the reply you want under **Choose**. Picking another supplier for the same part moves the selection. **Select lowest totals** starts with current, comparable offers. Review ties, parts with only one price and mixed currencies yourself. Check shipping separately.',
      ],
      [
        'Create the first draft',
        'Under **Supplier totals**, check the selected count and amount for a specific supplier and currency. Choose **Create draft PO** on that row. Without any boxes checked, the button includes all current replies on that supplier and currency row.',
      ],
      [
        'Finish the other groups',
        'Review the lines on the new draft. Return to the RFQ and check **Related orders** before creating another draft for the other supplier. Confirm that each part is ordered only once.',
      ],
    ],
    outcome:
      'Each draft references the RFQ and the supplier’s chosen lines. No order has been issued yet.',
    warning:
      'A supplier entered by hand is marked **Manual supplier · draft only**. Use a verified supplier record to submit an order.',
    related: ['quote-cost', 'po-draft', 'multi-quote'],
  },
  {
    id: 'purchase-permissions',
    page: 'settings',
    title: 'Set purchasing access for buyers, approvers and receivers',
    summary: 'A user manager can grant a buyer, approver or receiver the access their job needs.',
    terms:
      'who can receive purchase orders PO purchasing permissions user access cannot see prices buyer approver supplier quotes issue disabled missing permission set a maximum approval limit approval currency',
    steps: [
      [
        'Check your own access',
        'Check that you signed in with your own account. Tell a user manager which task you need to do and whether **Supplier Quotes** or **Purchase orders** is unavailable. Ask them to check your viewing permission and duties. Reopen Companion with your own sign-in after a change. The following steps are for the user manager.',
      ],
      [
        'Find the employee',
        'Open **Settings → Users** with user-management permission. Choose **Edit** on the employee’s account or **Add employee** for someone new. Confirm the name and sign-in before changing access. You cannot edit your own access or an administrator here.',
      ],
      [
        'Grant purchasing access',
        'Select **View supplier prices, quotes and purchase orders**. This lets the employee read purchasing details. Clearing it also clears the three purchasing duties below.',
      ],
      [
        'Choose additional duties',
        'Grant **Prepare quotes and purchase orders** to create requests, enter replies, edit orders and submit them for approval. Grant **Approve and issue purchase orders** for order decisions and supplier credits. For a receiver, leave both off and select **Receive and inspect purchase orders** for receipts, inspection, corrections and returns.',
      ],
      [
        'Set an approval limit if needed',
        'If **Limit purchase approvals** is available, select it to cap the full order amount. Enter **Maximum approval** and **Approval currency**. An approver with the limit off has no amount cap. If your company requires a cap and the option is missing, leave approval access off until a user manager can set it.',
      ],
      [
        'Confirm access',
        'Choose **Save access** for an existing account or **Create employee** for a new Companion sign-in. Check the user list, then have the employee reopen Companion under their own sign-in. If options are missing, verify the shared service supports those permissions.',
      ],
    ],
    outcome:
      'The employee can access the intended purchasing tasks. A service without pc/MRP delivery can still limit which actions are available.',
    related: ['invite', 'permissions', 'po-approve', 'po-receive'],
  },
  {
    id: 'po-draft',
    page: 'purchase-orders',
    title: 'Create a draft PO from a quote',
    summary:
      'A new PO requires a supplier quote. Start from the reply, check quantities and delivery, then submit for approval.',
    terms:
      'prepare create draft PO purchase order add quoted parts edit save submit for approval requested delivery ship to payment terms purchasing unit supplier instructions catalog price break quantity tier',
    steps: [
      [
        'Start with the supplier reply',
        'In **Purchasing → Purchase orders**, choose **Start from a quote**. If you see **View quotes**, give the RFQ number and line to a buyer who can prepare orders. Otherwise open the RFQ in **Supplier Quotes** and choose **Create draft PO** for the supplier and currency. Confirm the draft number.',
      ],
      [
        'Complete the header',
        'Enter **Payment terms**, **Ship to** and **Requested delivery**. Include your reference and supplier instructions if needed. Confirm an expected date for every line.',
      ],
      [
        'Check the units',
        'Enter **Order quantity** in the quoted unit. For example, 2 packs of 5 provide 10 stock units. Check **Stock quantity**, the original request, any extra quantity and the line amount. Order whole packs and confirm the purchase unit with the part record.',
      ],
      [
        'Adjust the contents',
        'Choose **Add quoted parts** to include another valid reply for this supplier and currency. Check the RFQ number, freight and other costs. After you save, **Catalog** shows the price per stock unit for that quantity when pc/MRP has a verified price break. Your order uses the supplier’s quoted price.',
      ],
      [
        'Save or submit',
        '**Save draft** keeps the order under **Drafts**. The practice connection can issue orders in USD only. For a quote in another currency, keep the original and ask the supplier for a USD quote. Once complete, choose **Submit for approval** and confirm the order is under **Awaiting approval**. If the quote changed or expired, open the latest response and review the price again.',
      ],
    ],
    outcome:
      'A draft or submitted order has a Companion number. Only a verified issue produces a pc/MRP PO number.',
    related: ['quote-award', 'po-charges', 'po-approve', 'purchase-permissions'],
  },
  {
    id: 'po-charges',
    revision: {
      number: 2,
      step: 'Check freight after receiving',
      note: 'See why freight locks after the first delivery and where to review later charges.',
    },
    page: 'purchase-orders',
    title: 'Confirm freight on a split PO or a changed quantity',
    summary: 'Review delivery charges and resolve a setup fee that prevents submission.',
    terms:
      'split freight order PO confirm reprice edited charge setup fee lot charge preventing submit blocked comparison only shipping mismatch combined RFQs locked after receiving confirmed freight read only',
    steps: [
      [
        'Compare the draft with the offer',
        'Check whether the draft includes every quoted part from one supplier RFQ at the original quantities. For an unchanged full offer, one consistent freight amount applies to that shipment.',
      ],
      [
        'Reconfirm shipping',
        'Before receiving, check shipping with the supplier if you split a request, mix RFQs or change the quantity. Use **Confirmed freight** for the new amount or enter 0 for a confirmed waiver. An original positive freight charge requires confirmation before submitting the changed shipment. Count the shipment charge only once.',
      ],
      [
        'Check freight after receiving',
        'After the first receipt, **Confirmed freight** keeps the original amount. For a price change, check **RFQ freight** in **Add quoted parts**. If freight was never quoted, choose a reply with freight left blank. Zero means a confirmed waiver. Review any extra charge on the next receipt under **Freight this delivery**.',
      ],
      [
        'Resolve any setup fee',
        'A separate setup charge is for comparison only. Save the draft and ask the supplier for an updated unit price before approval. Keep the actual fee recorded until the supplier confirms new terms.',
      ],
      [
        'Check the revised draft',
        'Confirm each order quantity still meets the supplier minimum and price break. Check tax and discounts, save the draft and compare the totals with the agreed terms before submitting.',
      ],
    ],
    outcome:
      'The draft reflects the intended shipment. Any unsupported setup charge stays visible for the buyer to resolve.',
    related: ['po-receive', 'freight-compare', 'quote-cost', 'po-draft', 'po-approve'],
  },
  {
    id: 'po-approve',
    page: 'purchase-orders',
    revision: {
      number: 2,
      step: 'Read the destination',
      note: 'Approval can leave the order waiting for issue. Check the destination before counting incoming stock.',
    },
    title: 'Approve a purchase order and check whether it was issued',
    summary: 'Check the effect on incoming stock and find orders awaiting release.',
    terms:
      'approve purchase order disabled issue pcMRP unavailable approval only ready to issue approved awaiting approval return for changes supplier order send button waiting order above my limit source check requested failed overdue stale retry',
    steps: [
      [
        'Open the approval queue',
        'Choose **Purchasing → Purchase orders → Awaiting approval**. Select the order. Check the supplier, ship-to location, dates, terms, RFQ references, stock quantities and merchandise total. Compare prior revisions under **History** when present.',
      ],
      [
        'Check your approval limit',
        'If you have a limit, compare it with the full order after discount, tax and freight. A 990 USD order with 20 USD freight totals 1,010 USD and exceeds a 1,000 USD limit. Leave an over-limit order or an order in a different currency for a qualified approver. For an unknown total, have the buyer confirm the charges or ask an unrestricted approver to review it.',
      ],
      [
        'Return an incorrect proposal',
        'Choose **Return for changes** and enter a reason if something needs correction. A buyer can also use **Recall** to bring a submitted proposal back for editing.',
      ],
      [
        'Read the destination',
        'With **Approval only · pc/MRP unavailable**, choose **Approve** to record the decision in Companion. The order appears under **Approved**. This adds no incoming stock. An existing PO keeps its issued quantities until pc/MRP confirms the amendment or cancellation.',
      ],
      [
        'Verify a practice issue',
        'Only on an enabled practice destination, use **Approve and issue to pc/MRP** or **Issue to pc/MRP** for a previously approved order. Check for the new PO number and **Open** status. If confirmation is missing, choose **Check pc/MRP** on this order.',
      ],
      [
        'Retry after a source check',
        'If you see **Check requested**, Companion paused before sending. Check the status at the bottom of the window. An unchanged source is fine if checked successfully within the last hour. Review the order again, then use **Issue to pc/MRP** if your approval was saved. Otherwise choose **Approve and issue to pc/MRP**. A refresh never sends the order for you.',
      ],
    ],
    outcome:
      'An approved order can still be waiting. An issued order has a verified PO number and an entry in its history.',
    warning:
      'A practice order does not reach the production company or send anything to the vendor. Keep copies marked **Practice copy** inside the test.',
    related: ['po-delivery', 'purchase-permissions', 'po-change', 'po-receive'],
  },
  {
    id: 'po-change',
    page: 'purchase-orders',
    title: 'Change a PO delivery date or cancel the open balance',
    summary: 'Revise an order without losing receipts or repeating a purchase by mistake.',
    terms:
      'amend PO change delivery date cancel purchase order withdraw reduce quantity edit open balance repeat copy revision history reprint original issued document historical print PDF',
    steps: [
      [
        'Check the status',
        'Open **Purchase orders**, find the PO and check **History** and **Receipt balances**. An issued order can be revised while open or partly received, once inspection holds are resolved.',
      ],
      [
        'Choose the right action',
        '**Revise order** starts an amendment. **Request cancellation** proposes closing the open balance. Enter the reason. **Repeat as draft** starts a separate purchase, so use that only when buying again.',
      ],
      [
        'Review an amendment',
        'Change the relevant fields and review every expected date. Keep received lines and quantities intact. Check the current supplier reply before selecting **Submit for approval**.',
      ],
      [
        'Confirm the decision',
        'Have an approver compare the proposal with the issued version. Issuing the approved amendment or cancellation requires the matching pc/MRP operation. Verify the result in **History** before relying on a new date or balance.',
      ],
      [
        'Print the earlier order',
        'In **History**, open the revision that issued the PO or posted an amendment. Choose **Print historical PO**. The copy retains the original quantities, prices and delivery details. Check the cancellation or superseded notice before filing it. Close the revision to return to the current order.',
      ],
    ],
    outcome:
      'The original PO and receipts stay linked to their revision history. An unissued proposal cannot change the supplier’s existing order.',
    related: ['po-approve', 'po-delivery', 'buyer-report'],
  },
  {
    id: 'po-delivery',
    page: 'purchase-orders',
    revision: {
      number: 2,
      step: 'Check the original order',
      note: 'Use Check order for a lost reply. If the posting is waiting for confirmation, follow the separate verification step.',
    },
    title: 'Check whether a PO or receipt went through',
    summary:
      'Recover a missing confirmation without placing the same order or receiving stock twice.',
    terms:
      'did the PO go through lost reply missing confirm check delivery interrupted timeout disconnected sending purchase order uncertain retry receipt duplicate failed confirmation packing slip',
    steps: [
      [
        'Check the original order',
        'If the reply was lost and **Check order** is visible, keep the form open. Match the PO and, for a receipt, the packing slip, quantity and date. Choose **Check order** to read the result of that request. It does not submit it again. If the answer is unclear, keep the original details and ask for help before another attempt.',
      ],
      [
        'Locate the existing operation',
        'Open **Purchase orders → Needs verification** and select the order showing **Waiting for confirmation**. Check the action beside the supplier and order number. Keep the original draft and packing slip.',
      ],
      [
        'Check before retrying',
        'For **Waiting for confirmation**, use **Check pc/MRP** on the original order. An approver checks order changes. A receiver checks receipts and inspection actions. If the button is missing or disabled, ask someone with access to verify the posting. Do not enter it again.',
      ],
      [
        'Read the evidence',
        'Check **History**, the PO number and **Receipt history** where applicable. For a return, confirm a separate debit number. If the action was declined, compare the current record with the requested change before trying again.',
      ],
      [
        'Escalate an unresolved result',
        'If it still says **Waiting for confirmation**, give the person managing Companion the order number, supplier, action, date and packing slip. Wait for reconciliation before starting anything new.',
      ],
    ],
    outcome:
      'You have either a confirmed operation or a specific open check. Avoid creating a second order or recording a second delivery.',
    related: ['po-approve', 'po-receive', 'connection'],
  },
];
