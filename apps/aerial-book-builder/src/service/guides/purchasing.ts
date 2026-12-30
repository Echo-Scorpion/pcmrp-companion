import type { Guide } from './guide';

export const purchasing: Guide[] = [
  {
    id: 'net-demand',
    page: 'mrp',
    revision: {
      number: 2,
      step: 'Check delivery risks',
      note: 'The delivery view traces late supply to the affected sales order and BOM path.',
    },
    title: 'Explain a make or buy quantity',
    summary: 'Trace demand, shelf minimum, negative stock and purchase orders to the shortage.',
    terms:
      'why asking make MRP calculation how much need on order demand minus negative stock shelf replenish max minimum deficit decal shortage eligible stock pcMRP avail stale delivery risks overdue held missing dates',
    steps: [
      [
        'Locate the part',
        'Open **Purchasing MRP** and check the planning date and source time. Find the part and choose its **Make or buy** quantity to open **Why this quantity?**',
      ],
      [
        'Separate orders from shelf needs',
        'Check **Order demand** for orders and their components. **Shelf requirement** includes shelf minimums and components used to restore minimums. The maximum marks the upper limit. Never add the shelf minimum a second time.',
      ],
      [
        'Check usable supply',
        'Read **Stock and purchase orders**. Check eligibility and due dates, then check **How supply was applied**. An open PO can cover only what has actually been allocated here.',
      ],
      [
        'Check delivery risks',
        'Choose **Delivery risks** when it appears beside the shortage count. A Friday receipt can cover ten units needed Tuesday and leave zero to buy. Choose **Why?** to see the affected order, BOM path and receipt date. Confirm unknown dates separately. Held quantities stay out of applied supply.',
      ],
      [
        'Check the arithmetic',
        'Add order demand, shelf requirement and any inventory deficit. Subtract **Supply applied**. For example, 8 on order from customers plus a minimum of 5, with 10 eligible and applied, leaves 3 short. With −2 on hand and no other need or supply, the deficit alone leaves 2 short.',
      ],
      [
        'Check the recommendation',
        'For a purchase, check order sizes and any over-maximum warning. For an in-house part, check the make quantity. Resolve any supply or unit warning before acting.',
      ],
    ],
    outcome:
      'The shortage explains the material still needed. Purchasing terms can raise the actual order quantity above the shortage.',
    tip: 'Companion calculates requirements from its captured source. A part held as a Part in pc/MRP does not contribute its BOM components. For an aerial, check the Assembly status and eligible finished stock first.',
    related: ['supplier-terms', 'plan-list', 'stock-detail'],
  },
  {
    id: 'plan-list',
    page: 'mrp',
    revision: {
      number: 2,
      step: 'Recover from a missed check',
      note: 'Check when the source was last verified and which plan is on screen before relying on its dates.',
    },
    title: 'Find and print material requirements',
    summary: 'Select the types you want to buy and find parts across the entire shortage list.',
    terms: 'filter purchased parts only search S/O Ctrl F print report MRP pages missing row types',
    steps: [
      [
        'Check the run',
        'Open **Purchasing MRP**. Compare the source ID, age and **Policy revision** with **Shortages**. **Checked, unchanged** means pc/MRP was checked again and the same snapshot still applies. Wait for any pending recalculation to finish.',
      ],
      [
        'Recover from a missed check',
        'PO issue and amendments require a successful check within the last hour. Choose **Refresh Inventory** to read the latest result. If the check is still missing, failed or overdue, give support the source ID and last check time. Review the updated plan before retrying the order.',
      ],
      [
        'Filter the list',
        'Use **Part types** to select the types to include. Choose **All part types** to clear that filter. If you arrived from another page, use **Clear part filter** to return to the full list.',
      ],
      [
        'Find a row',
        'In **Search shortages**, type a number, description or type. Ctrl+F focuses the same search. Use Enter and Shift+Enter to move through matches, including rows outside the visible area.',
      ],
      [
        'Print the selection',
        'Check the filters before choosing **Print**. The search box moves between matches. Use filters to control which rows belong to the report. Review the print preview and printer before sending.',
      ],
    ],
    outcome:
      'The report reflects the current filtered list. A type hidden in Settings stays out of the list.',
    related: ['net-demand', 'route-shortage', 'multi-quote'],
  },
  {
    id: 'supplier-terms',
    page: 'mrp',
    title: 'Check supplier terms and unknown pack sizes',
    summary: 'Read the supplier price, lead time, pack size and purchasing unit before ordering.',
    terms:
      'pack size unknown purchasing unit order multiple package quantity buy supplier terms vendor lead time prices',
    steps: [
      [
        'Open supplier terms',
        'In **Purchasing MRP**, choose the row’s **Suppliers** action. Check **Supplier data as of**. Use **Supplier for this part** to review one vendor at a time.',
      ],
      [
        'Read the source',
        'Check lead time, supplier part number, price breaks and currency. Look for **Pack size (part record)** and **Purchase unit (part record)**. These values can remain the same when you select another supplier.',
      ],
      [
        'Check the units',
        'A shortage of 7 each can require 1 pack of 10 when the terms establish that pack size. An **unknown** pack means the part record lacks enough verified information to size the order. Even a unit labeled EA alone cannot establish an order multiple.',
      ],
      [
        'Choose what to do',
        'For current terms, choose **Use this supplier** where available. The choice is saved on this computer. If a price or pack is missing, choose **Request quote** and ask for the quantity in stock units.',
      ],
    ],
    outcome:
      'You can tell which information comes from the part record and which came from the selected supplier.',
    warning:
      'Check the quoted pack before making a commitment. The shortage by itself is a stock quantity.',
    related: ['net-demand', 'supplier-prices', 'quote'],
  },
  {
    id: 'quote',
    page: 'quotes',
    title: 'Start a supplier quote request',
    summary: 'Choose parts, quantities and a supplier, then print an RFQ for that supplier.',
    terms:
      'supplier quote new request RFQ vendor start ask price part inventory send purchase quotation',
    steps: [
      [
        'Start a request',
        'Open **Supplier Quotes → New request**. If you already have the part open, choose **Request quote** in Inventory or supplier terms instead.',
      ],
      [
        'Add the parts',
        'Enter the part number or use **Search inventory** to pick it. Check the description and enter each requested quantity in the displayed stock unit.',
      ],
      [
        'Choose recipients',
        'Use **Listed suppliers** to select a supplier. If you need an unlisted supplier, enter its name and choose **Add supplier**. Confirm its identity and which parts to include.',
      ],
      [
        'Check and save',
        'Review the requested parts and suppliers under **Requests to create**. Choose **Save quote request**. Check the saved RFQ number before continuing.',
      ],
      [
        'Give the supplier its request',
        'Open the saved RFQ, choose **Supplier to print** when needed and use **Print RFQ**. Check the addressee and quantities. Deliver that supplier’s request through your usual channel.',
      ],
    ],
    outcome:
      'You have a saved RFQ for tracking replies. Saving a request does not place an order or send an email.',
    related: ['multi-quote', 'whole-quote', 'quote-replies', 'supplier-terms'],
  },
  {
    id: 'multi-quote',
    page: 'quotes',
    title: 'Create multiple RFQs for selected parts',
    summary: 'Start in MRP and request competing prices even when suppliers cover different lines.',
    terms:
      'quote selected parts purchasing MRP multi quote bulk competing suppliers group separate overlap several',
    steps: [
      [
        'Select the parts',
        'In **Purchasing MRP**, check the rows for the parts to quote. Choose **Quote selected**. Check the requested quantities and stock units for each line.',
      ],
      [
        'Choose the suppliers',
        'Review **Suppliers to ask**. Add the vendors you want to invite. Verify which lines each one can supply. Remove a line from an invitation if that supplier should skip it.',
      ],
      [
        'Check coverage',
        'Look for missing suppliers or a supplier with no parts. Give each part a recipient and remove any empty invitation. For an unlisted supplier, review the entire set of lines.',
      ],
      [
        'Review the split',
        'Under **Requests to create**, compare the groups. Suppliers covering the same lines can compete on one RFQ. If one offers only brackets and another offers brackets and pins, expect separate requests.',
      ],
      [
        'Save and verify',
        'Choose **Create 2 quote requests** for two groups, or the matching count for your selection. For one RFQ use **Save quote request**. Open each resulting RFQ and use **Supplier to print** and **Print RFQ** to prepare a separate copy for each recipient.',
      ],
    ],
    outcome:
      'Each chosen supplier has the intended parts. You can record answers under the corresponding RFQ.',
    related: ['quote', 'quote-replies', 'plan-list'],
  },
  {
    id: 'quote-replies',
    page: 'quotes',
    title: 'Record supplier replies and compare offers',
    summary: 'Compare per-piece and per-pack pricing, dates and lead times for the same request.',
    terms:
      'record price quote reply edit compare offers supplier totals partial extended price lead currency valid through',
    steps: [
      [
        'Find the RFQ',
        'Open **Supplier Quotes** and search saved requests by part number, description or supplier. Choose the RFQ and confirm the requested quantity.',
      ],
      [
        'Enter the offer',
        'Choose **Record reply** for the correct supplier and part. Enter the price and currency. Check **Price basis**. For a pack price, enter the number of stock units per pack.',
      ],
      [
        'Add terms and save',
        'Record the supplier reference, lead time and validity date when available. Open **Payment terms, minimum order and charges** for the extra terms. Choose **Save reply**. For a supplier who priced several lines, use **Enter quote from** on the RFQ.',
      ],
      [
        'Compare like quantities',
        'Review the extended prices, pack counts and supplier totals. Compare the same currency and covered lines. A partial amount leaves at least one part unquoted.',
      ],
      [
        'Compare suppliers on separate requests',
        'When two requests from the same list share a part, its table shows both suppliers. Use the **RFQ** link by the other supplier to record a reply or create a draft there. **Related orders** shows if another buyer has already ordered that part. Printing keeps the other supplier’s details private.',
      ],
      [
        'Correct a response',
        'Use **Edit reply** to change the recorded terms. If another buyer saved a newer reply, cancel and reopen it before making any corrections.',
      ],
    ],
    outcome:
      'The saved RFQ shows the coverage and cost of each offer. Check validity and delivery before choosing a supplier.',
    related: ['quote-cost', 'quote-award', 'multi-quote', 'supplier-prices'],
  },
];
