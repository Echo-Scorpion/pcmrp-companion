import { captionsFor, type Tutorial } from './tutorial';

export const supplyTutorials = [
  {
    id: 'delivery-risk',
    page: 'mrp',
    title: 'Check a delivery risk when MRP shows no shortage',
    summary: 'Trace a late or undated quantity to the purchase line assigned to a specific build.',
    terms:
      'MRP Date Lock no shortage delivery risks before need after need due by need late purchase order date unknown lock allocated demand purchase line eligible',
    steps: [
      [
        'Open delivery risks',
        'In **Purchasing MRP** or **Shortages**, check the planning date. Choose **Delivery risks**. A part can have enough open supply in total while an order still needs that supply earlier.',
      ],
      [
        'Check the affected demand',
        'Choose **Why this quantity?**. In **Delivery by demand**, locate the sales order, quantity and allocated PO line. Distinguish **PO date unknown** from a known late delivery.',
      ],
      [
        'Trace the lock to the line',
        'Check **MRP Date Lock** on that specific allocation. In **Stock and purchase orders**, verify the PO and line. A locked line can still count as eligible supply. Another line on the same PO may serve a different need.',
      ],
      [
        'Choose the next check',
        'Confirm an unknown date with the buyer. For a late line, ask about an earlier delivery and follow the approved change process. Check the current record again before ordering more.',
      ],
    ],
    outcome:
      'You can distinguish a date problem for one sales order from a need to buy more. The review leaves purchase dates and quantities unchanged.',
    related: ['net-demand', 'split-promise', 'route-shortage'],
    captions: [
      'A plan can have enough units but still have a delivery at risk.',
      'Trace this part to the sales orders and the supply assigned to each.',
      'SO 101 has no confirmed PO date. Start by checking that date.',
      'SO 102 needs four units earlier. Check the lock on line 004 before asking about delivery.',
      'SO 103 is covered by its need date. It has a different allocation.',
      'The locked line still counts toward supply. Check the timing before buying again.',
    ],
  },
  {
    id: 'split-promise',
    page: 'purchase-orders',
    title: 'Record a supplier promise across two delivery dates',
    summary: 'Schedule stock units by date and see how many are promised after the requested date.',
    terms:
      'supplier confirmation split delivery split promises two dates partial shipment stock quantity scheduled EA packs late supplier acknowledge',
    steps: [
      [
        'Start with the issued order',
        'Choose **Record supplier confirmation**. Enter the **Supplier confirmation reference**, the **Acknowledged on** date and the first **Promised delivery**. Check the requested date on the specific line.',
      ],
      [
        'Schedule stock units',
        'Choose **Split delivery** for the line. Enter a stock quantity for each distinct date. Two packs of five are ten EA in this example. The first delivery is 6 EA and the second is 4 EA.',
      ],
      [
        'Check the total and late units',
        'Compare the scheduled total to the quantity shown for the line. If Save is unavailable, check missing quantities, repeated dates and the total. Confirm the amount shown as late with the buyer.',
      ],
      [
        'Save the promise',
        'Choose **Save confirmation**. Review the dates and quantities on the order. Use **Update confirmation** for a revised supplier promise, after checking any receipts recorded since then.',
      ],
    ],
    outcome:
      'The ten units are scheduled. Six arrive by the requested date and four are promised later. A promise records no receipt.',
    related: ['po-delivery', 'delivery-risk', 'po-receive'],
    captions: [
      'Open supplier confirmation on the correct issued order.',
      "Enter the supplier's reference and the date the supplier acknowledged the order.",
      'Start with the first promised date.',
      'Use Split delivery when one line is arriving on different days.',
      'Schedule six stock units on January 5. Use EA even though you ordered packs.',
      'Schedule the remaining four units on January 8.',
      'The total is ten. Four units are promised after the requested line date.',
      'Save the supplier promise. Receiving remains a separate step.',
      'Read both dates back on the order and follow up on the late units.',
    ],
  },
  {
    id: 'order-filters',
    page: 'purchase-orders',
    title: 'Clear order filters when a PO disappears',
    summary: 'Combine search and follow-up criteria, then return to the full order list.',
    terms:
      'search find purchase orders no matching orders missing PO clear order filters awaiting supplier confirmation freight to review',
    steps: [
      [
        'Find an order or part',
        'In **Purchase orders**, check the selected view. Enter a part number, PO number or supplier in **Find purchase orders**. Keep any leading zeros.',
      ],
      [
        'Combine follow-up criteria',
        'Choose **Awaiting supplier confirmation** to narrow the results. Adding **Freight to review** keeps only matches that meet both conditions.',
      ],
      [
        'Recover an empty list',
        'If you see **No matching orders**, remove one condition at a time. Choose **Clear filters** to remove search text and filters together. Confirm the view and account before creating a replacement draft.',
      ],
    ],
    outcome: 'You can bring a hidden PO back into view without changing the order.',
    related: ['po-delivery', 'freight-compare', 'buyer-report'],
    captions: [
      'Find purchase orders by a part number. Keep the leading zeros.',
      'Limit the list to orders waiting for confirmation.',
      'Adding Freight to review asks for orders that meet both conditions.',
      'No orders match this combination. The original order is still there.',
      'Remove just the freight condition to keep the search and confirmation filter.',
      'Clear filters resets the search and both conditions at once.',
    ],
  },
  {
    id: 'po-precision',
    page: 'purchase-orders',
    title: 'Fix a quantity or price that blocks PO approval',
    summary: 'Read the line message and correct the source of the value before submitting.',
    terms:
      'PO pc/MRP order quantity too many decimal places precision three decimals price six decimal places stock quantity purchase packs limit revised quote submit disabled cannot approve',
    steps: [
      [
        'Identify the field and unit',
        'Read the message beside the part number. Check **Order quantity** in purchase units and the converted stock quantity. Packs can exceed the stock limit even when the purchase quantity fits.',
      ],
      [
        'Correct a quantity',
        'Check the intended amount with the requester. For a three-decimal limit use an agreed value that fits. A draft can preserve an unresolved value for review while **Submit for approval** remains unavailable.',
      ],
      [
        'Check the price conversion',
        'When the cost per stock unit needs more than six decimals, check the quoted pack size and price. Obtain a revised quote if required. Do not silently round the supplier offer.',
      ],
      [
        'Check readiness again',
        'Review the quantities, prices and extended totals after correcting the line. Confirm **Submit for approval** is available before requesting review.',
      ],
    ],
    outcome:
      'The corrected order can be reviewed without losing the original offer or sending a second order.',
    related: ['po-draft', 'quote-replies', 'po-approve'],
    captions: [
      'Large pack counts can exceed the stock quantity limit after conversion.',
      'Read the part number and unit in the message. Check the original request.',
      'Correct the pack count to the two packs requested in this example.',
      'This second line has four decimal places. Check the quantity allowed for this unit.',
      'A draft keeps the unresolved entry available for review.',
      'The message points to the purchase quantity and its three-decimal limit.',
      "Use the agreed quantity. Never silently round a supplier's price or requested amount.",
      'Submission is available again. Recheck totals before asking for approval.',
    ],
  },
  {
    id: 'po-blanket',
    page: 'purchase-orders',
    title: 'Create a release from a blanket agreement',
    summary: 'Separate the contract quantity from the smaller amount needed on one delivery date.',
    terms:
      'blanket agreement contract reference release through new release draft schedule against agreement release quantity purchase units packs supply approval',
    steps: [
      [
        'Prepare the agreement',
        'On a draft from the quote, select **Blanket agreement**. Enter the agreed quantity, payment terms, destination, **Release through** date and **Contract reference**.',
      ],
      [
        'Review the terms',
        'Choose **Submit for approval**. An authorized reviewer checks the contract, then chooses **Approve agreement** if appropriate. Verify the agreement reference. Approval alone does not issue a purchase order.',
      ],
      [
        'Request a delivery',
        'On the approved agreement choose **New release**. Set the **Requested delivery** date within the agreement and enter the **Release quantity** in purchase units. Check remaining allowance and stock conversion.',
      ],
      [
        'Check the release draft',
        'Choose **Create release draft**. Check the reference, inherited terms, quantities and delivery date. Route the release through its own approval and issue process.',
      ],
    ],
    outcome:
      'An agreement for ten packs can have a release draft for three packs, or fifteen EA. Only an issued release can provide incoming supply.',
    related: ['po-draft', 'po-approve', 'po-delivery'],
    captions: [
      'Start with the quoted items. Choose Blanket agreement to set terms for later releases.',
      'Enter the agreement quantity in purchase units. This example covers ten packs.',
      'Check the terms, destination and last permitted release date.',
      'Use the agreed contract reference so you can find it again.',
      'Submit the agreement for review.',
      'An authorized reviewer can approve the terms. This step orders no stock.',
      'Create a release when the next delivery is needed.',
      'Choose a delivery date within the agreement.',
      'Release three packs this time. Check the conversion to fifteen stock units.',
      'A release draft needs its own review and issue before it represents incoming supply.',
    ],
  },
  {
    id: 'replacements',
    page: 'purchase-orders',
    title: 'Link a verified no-charge replacement delivery',
    summary:
      'Match an accepted delivery to the correct return and leave the remaining quantity outstanding.',
    terms:
      'link verified no charge replacement delivery receiver matching deliveries replacements debit number still due no double receiving agreement accepted balance',
    steps: [
      [
        'Find the original return',
        'In **Purchase orders** choose **Replacements**. Select the original PO. Check the agreement reference, part, debit number and quantity still due. An agreement adds no stock.',
      ],
      [
        'Check the actual delivery',
        'Choose **Link delivery**. In **Matching deliveries**, select the accepted receiver on the separate replacement PO. Check the replacement PO, receiver number and packing slip against the evidence.',
      ],
      [
        'Link once',
        'Choose **Link verified delivery** only when the delivery is correct. If no match is available, verify the delivery record with Receiving. Do not make another receipt to clear the return.',
      ],
      [
        'Recheck the balance',
        'Read the link and the remaining quantity. When two EA were due and one EA was accepted, one EA remains due. Check existing links before repeating a request.',
      ],
    ],
    outcome:
      'The accepted delivery can satisfy part of the agreement without increasing stock a second time.',
    related: ['po-return', 'supplier-credit', 'po-receive'],
    captions: [
      'Open Replacements to find returns with an agreement.',
      'Start from the original PO. Two units are still due on this agreement.',
      'Link a delivery that Receiving has already accepted.',
      'Match the separate replacement PO and receiver. This delivery accounts for one unit.',
      'Confirm the packing slip against the accepted delivery before linking.',
      'Link only a verified match, then check the balance. Do not receive the same delivery again.',
    ],
  },
] as const satisfies readonly Tutorial[];

export const supplyCaptions = captionsFor(supplyTutorials);
