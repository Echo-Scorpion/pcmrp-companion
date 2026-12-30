import type { Guide } from './guide';

export const inventory: Guide[] = [
  {
    id: 'export-excel',
    page: 'inventory',
    title: 'Export Inventory or a BOM to Excel',
    summary: 'Save a workbook for filtered parts, a BOM, a planning list or purchasing records.',
    terms:
      'spreadsheet workbook xlsx Excel export inventory parts BOM quantities MRP shortages RFQ orders rows filters download save',
    steps: [
      [
        'Choose the source',
        'Start from **Inventory**, **Parts**, **Find BOMs**, an open BOM, a BOM report, **Purchasing MRP** or **Shortages**. Purchasing also offers Excel on saved RFQs, purchase orders and the **Buyer report**.',
      ],
      [
        'Set the scope',
        'Apply the filters you need and check the result count. For a BOM report, choose the report, date and build quantity first. Check any source or planning warnings.',
      ],
      [
        'Check which version to share',
        'An open BOM can include working edits. Check its revision and save the Preliminary if needed. The purchase order export contains the saved order and its history. Save changes first if you need them in the file.',
      ],
      [
        'Save the workbook',
        'Choose **Export Excel** and pick a location and file name in the Windows save dialog. Wait for confirmation before opening the workbook. Cancel the dialog to leave the destination unchanged.',
      ],
      [
        'Check the file',
        'Open the workbook and check part numbers, units and totals against the selected view. On a filtered list, matching rows can extend beyond what was visible on screen.',
      ],
    ],
    outcome:
      'The workbook is a snapshot of the exported view. Editing the file does not update Companion or pc/MRP.',
    related: ['find-part', 'bom-report', 'plan-list', 'import-bom'],
  },
  {
    id: 'find-part',
    page: 'inventory',
    title: 'Find a part by number or description',
    summary: 'Combine multiple search terms, narrow the results and open the right part.',
    terms:
      'search multiple terms and wildcard asterisk ampersand filter stock UPR CIS advanced location code lookup',
    steps: [
      [
        'Start in Inventory',
        'Type a part number or words from its description in **Search inventory**. For a boom containing both UPR and CIS, type *UPR* & *CIS*.',
      ],
      [
        'Narrow the list',
        'Choose **Advanced search** to combine your text with a part type, location code, stock status or range. For a negative balance, put a negative number in the maximum for **On hand**.',
      ],
      [
        'Review the matches',
        'Choose **Show matching parts**. Scroll or sort the results, then choose a part number to open **Part details**.',
      ],
      [
        'Return to the list',
        'Close the details to keep the search. Choose **Clear all** when you want to remove filters and start a different search.',
      ],
    ],
    outcome: 'You have the part number, description and current quantities for the matching item.',
    tip: 'Where a form offers **Search inventory**, you can also type an exact part number directly into the form.',
    related: ['stock-detail', 'supplier-prices', 'assign-type'],
  },
  {
    id: 'stock-detail',
    page: 'inventory',
    title: 'Read stock, demand and where a part is used',
    summary: 'Check quantities and parent assemblies before deciding what to make or buy.',
    terms:
      'on hand inventory lookup part detail panel popout balance availability avail shortage where used parent stock negative',
    steps: [
      [
        'Open the part number',
        'Choose a linked part number in a list. In Inventory, the part opens in **Part details**. Confirm the number, description and stock unit.',
      ],
      [
        'Check the quantities',
        'On the **Inventory** tab, compare on-hand stock with open demand, any included minimum and incoming supply. Keep a negative on-hand quantity in the calculation.',
      ],
      [
        'Check parent assemblies',
        'Look under **Where this part is used**. For the current assembly, choose **Open BOM** to inspect its direct components.',
      ],
      [
        'Follow the task',
        'For purchasing, open **Pricing** for price breaks or **Purchasing** for order history and supplier terms. Use **Back** to return from another screen.',
      ],
    ],
    outcome:
      'You can trace the part to the assembly that uses it and check whether incoming supply already covers a need.',
    tip: 'For the split between order needs and shelf replenishment, inspect the quantity on the MRP screen.',
    related: ['supplier-prices', 'part-purchasing', 'find-part'],
  },
  {
    id: 'part-purchasing',
    page: 'inventory',
    title: 'Check purchase history for a part in Inventory',
    summary:
      'Trace open supply, the last recorded price and a supplier’s terms from the part drawer.',
    terms:
      'inventory purchasing history item past orders last purchase cost supply due vendor terms part number PO previous price lead time',
    steps: [
      [
        'Open the part',
        'In **Inventory**, choose the part number. Check the description and stock unit. Choose the **Purchasing** tab. If it is missing, check purchasing access for your account.',
      ],
      [
        'Check open supply',
        'Review **Companion orders** when present. Under **Purchase history**, check the pc/MRP snapshot date, open and partial lines, late items and the remaining stock units. Use **Buyer report** to open a longer list filtered to this exact part.',
      ],
      [
        'Read the prior cost',
        'Compare the recorded price per order unit with the stock unit. Check currency and terms. The last receipt or an older order may have different pricing from a current quote.',
      ],
      [
        'Request a fresh price',
        'Under **Supplier terms**, confirm the vendor number, lead time, payment terms and any pack conversion. **Price breaks** opens the Pricing tab. **Request quote** on an eligible supplier starts an RFQ for this part and supplier. Verify the quantity before saving it.',
      ],
    ],
    outcome: 'You can check an existing order before asking a vendor for a new quote.',
    related: ['buyer-report', 'supplier-prices', 'quote', 'purchase-permissions'],
  },
  {
    id: 'supplier-prices',
    page: 'inventory',
    title: 'Compare supplier prices on a part',
    summary: 'Review price breaks, purchasing units and the date of the saved catalog.',
    terms:
      'vendor prices pricing cost quote different same no verified price breaks packs currency',
    steps: [
      [
        'Open the part',
        'Find the item in **Inventory** and choose its part number. Confirm the description in **Part details**.',
      ],
      [
        'Choose Pricing',
        'Read **Supplier data as of** above the vendor list. Check any warning about the age of the supplier catalog.',
      ],
      [
        'Compare the right quantities',
        'Look for each supplier’s price breaks. Compare prices in the same currency for the same amount of stock. A price per pack and a price per piece cover different quantities.',
      ],
      [
        'Ask for current terms',
        'If a vendor shows no verified price or you need a fresh offer, choose **Request quote**. Confirm the part number and quantity on the request.',
      ],
    ],
    outcome: 'You can distinguish a recorded vendor price from a price that still needs a quote.',
    related: ['find-part', 'stock-detail'],
  },
  {
    id: 'assign-type',
    page: 'inventory',
    title: 'Change part types individually or in bulk',
    summary: 'Apply the same existing type to several parts at once, even across searches.',
    terms:
      'classify several items at once multiple switch classifications change type select all shift click batch bulk category purchased overrides',
    steps: [
      [
        'Check the part',
        'Open **Inventory** and check the part number. For one part, choose its type badge and the desired type. For several parts, start with the row checkboxes.',
      ],
      [
        'Select a range',
        'Check the first part, then hold Shift and check the last part in the range. Search again to add other parts. Open the selected count to review the exact part numbers.',
      ],
      [
        'Choose the type',
        'For a group, use **Part type for selected parts**. Choose an existing type, or choose **Use PCMRP classification** to remove the overrides.',
      ],
      [
        'Confirm the change',
        'Choose **Apply** for a single part or the button showing the number of selected parts. Wait for confirmation. If someone else changed the policy, review the new values before trying again.',
      ],
    ],
    outcome:
      'The shared type updates across screens. Quantities can continue recalculating after the type is confirmed.',
    warning:
      'A type change applies to the part everywhere it is used. Check the selected count, including any parts hidden by the current filter.',
    tip: 'If the types are read-only, ask for **Assign existing part types** permission. Adding a new type is a separate permission.',
    related: ['part-types', 'permissions'],
  },
];
