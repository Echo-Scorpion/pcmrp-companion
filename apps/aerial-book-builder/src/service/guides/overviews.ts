import { sections, type GuidePage } from './guide';
import { captionsFor } from './tutorial';

type Step = [heading: string, detail: string, caption: string];

// Each short tour has a caption for every written step. The matching
// full-window story uses the same page key in tests/e2e/guideOverviews.
function overview<P extends GuidePage>(
  page: P,
  summary: string,
  related: string[],
  outcome: string,
  stages: Step[],
) {
  return {
    id: `overview-${page}` as const,
    page,
    kind: 'overview' as const,
    title: sections[page] + ' overview',
    terms: 'introduction tour walkthrough beginner basics getting started',
    summary,
    related,
    outcome,
    steps: stages.map(([heading, detail]) => [heading, detail] as const),
    captions: stages.map(([, , caption]) => caption),
  };
}

export const overviews = [
  overview(
    'basics',
    'See how to move between tasks, check the source and ask for help while a form is open.',
    ['welcome', 'navigation', 'learn-help', 'connection'],
    'You can find a page or a guide and return to the work in front of you.',
    [
      [
        'Check where you are',
        'Look at the company or practice label before making changes. **Connected** means the service answered. Read the separate source check before relying on quantities.',
        'Start with the connection and source check. Verify the company before changing anything.',
      ],
      [
        'Choose your work',
        'Use the side menu or **Ctrl+K** to find a page. A linked part number can carry the item from an order or shortage straight into Inventory.',
        'Use the menu to find the next task. Ctrl+K also searches pages.',
      ],
      [
        'Get an answer in place',
        'Choose **Help** beside a page title for its guides. Press **F1** anywhere for the full library. **Esc** returns you to the open task.',
        'Help beside the title starts with that page. F1 opens the full library.',
      ],
      [
        'Use the next step',
        'Search in your own words. **Overviews** explain what a page does. **Recovery** helps with interrupted tasks. Completion marks are personal reminders.',
        'Choose Overviews for a short introduction, then open a task guide when you need the detail.',
      ],
    ],
  ),
  overview(
    'inventory',
    'Trace a part from the stock balance to the assemblies that need it.',
    ['find-part', 'stock-detail', 'part-purchasing', 'supplier-prices'],
    'You can explain a shortage and find the next person or page to check.',
    [
      [
        'Start with the part',
        'Search by number or description. Check the source date, part type and unit before using the quantities.',
        'Inventory brings the part list and the current stock calculation together.',
      ],
      [
        'Read the balance',
        'Open the number and compare **Demand**, **Eligible stock** and **Open purchases**. The remaining requirement can also reflect a shelf minimum.',
        'A linked part number opens its balance and related information.',
      ],
      [
        'Follow the demand',
        'Expand **Where this part is used** to see its parents. Check the BOM if you need the quantity per assembly.',
        'Which assembly needs this part? Where this part is used shows its parents.',
      ],
      [
        'Choose a handoff',
        '**Pricing** shows supplier breaks when available. **Purchasing** can show order history. If those tabs are missing, check your access.',
        'Pricing and Purchasing help buyers check suppliers without losing the part.',
      ],
    ],
  ),
  overview(
    'books',
    'Follow a sales order into a production packet and see what to check before it leaves the desk.',
    ['book-start', 'book-components', 'book-print', 'checklist-match'],
    'The selected units, packet contents and warnings can be reviewed together before output.',
    [
      [
        'Choose the units',
        'Open **Book Builder**. A Book can group several orders or selected aerials. Pick the starting point that matches the work in front of you.',
        'Book Builder gathers the material needed for a production packet.',
      ],
      [
        'Look at one order',
        'Select a sales order and match the unit list to the job. Open **Book options** to confirm the intended sections and checklist.',
        'Select an order to see which units and sections will be included.',
      ],
      [
        'Review the packet',
        'Check components and proposed Work Orders for each unit. Resolve missing drawings or ask Engineering before accepting a warning.',
        'Review components and Work Orders for the selected units. Check warnings before proceeding.',
      ],
      [
        'Keep a traceable copy',
        'Use **Build PDF** for a retained file or **Print** to review print groups. For an interrupted attempt, start with the original job in **Book history**.',
        'Build PDF keeps the Book together. Print offers a separate review of the groups.',
      ],
    ],
  ),
  overview(
    'reports',
    'See how a sales order selection becomes a report you can reopen.',
    ['production-report', 'report-history', 'printer'],
    'You can check the selection and return to a saved result without generating another copy.',
    [
      [
        'Set the question',
        'Open **Production Reports** to compare material requirements across orders. Check the source before choosing a selection.',
        'Production Reports shows requirements across a selection of orders.',
      ],
      [
        'Narrow the scope',
        'Use **Sales Orders** to limit the calculation to the jobs you need. Check for extra or missing orders.',
        'A sales order narrows the calculation. This example uses one order.',
      ],
      [
        'Check the result',
        'Review the filtered totals and investigate unexpected quantities before sharing a report.',
        'Check the filtered totals before creating a PDF.',
      ],
      [
        'Reopen the same report',
        '**Generate PDF** creates a retained result. Look in **Report history** for generated reports or previous calculations before repeating the work.',
        'Generate PDF creates a result you can return to through Report history.',
      ],
    ],
  ),
  overview(
    'work-orders',
    'Start with one assembly and see how build quantity affects a Work Order packet.',
    ['work-order', 'packet-components', 'packet-print', 'route-shortage'],
    'You can distinguish the number to make from the number of paper copies.',
    [
      [
        'Pick the assembly',
        'Open **Work Orders** when you need a packet for specific quantities. Use an assembly number or search by description and type.',
        'Use Work Orders for an assembly and a quantity you specify.',
      ],
      [
        'Check the match',
        'Choose **Search assemblies** to confirm the exact part. Verify the part class in Inventory if an expected assembly is missing.',
        'Search the assembly list to identify the item to make.',
      ],
      [
        'Plan the quantity',
        'Select the assembly. Compare any suggested replenishment with the work requested. Enter your own build quantity.',
        'Check the matching assembly before setting a build quantity.',
      ],
      [
        'Check the packet',
        '**Add** brings the assembly into the list for review. Expand it to check usage, then generate the retained PDFs when ready. Set print copies separately.',
        'Manual quantity controls what to make. Copies per packet controls the paper sets later.',
      ],
    ],
  ),
  overview(
    'shortages',
    'See how a shortage reaches the person who can act on it.',
    ['route-shortage', 'net-demand', 'part-types'],
    'You can inspect the requirement and continue on the right page without retyping a part number.',
    [
      [
        'See what is short',
        'Open **Shortages** and check the date of the plan. A shortage identifies demand that current eligible supply cannot cover.',
        'Shortages groups material needs for a first review.',
      ],
      [
        'Focus on your work',
        'Use **Part types** to narrow the list. If a type is missing, check its visibility in Settings with your administrator.',
        'Filter to a type that belongs to your team.',
      ],
      [
        'Choose how to follow up',
        'A part number opens Inventory. The **Open in** action follows the destination configured for that type, such as Work Orders or Purchasing MRP.',
        'The linked number opens Inventory. Open in takes the same part to the configured task.',
      ],
      [
        'Check before adding work',
        'On the destination page, confirm the part and quantity. **Back** returns to the filtered list for the next shortage.',
        'This type goes to Work Orders for a quantity check before anyone adds a packet.',
      ],
    ],
  ),
  overview(
    'mrp',
    'Separate what to buy from what is already on order and at risk of arriving late.',
    ['plan-list', 'net-demand', 'delivery-risk', 'supplier-terms'],
    'You can decide whether to review a quantity, contact a supplier or check an expected receipt.',
    [
      [
        'Check the basis',
        'Start with the planning date and source check. Confirm that the data is current enough for the decision before using quantities.',
        'Purchasing MRP starts with a dated snapshot and source check.',
      ],
      [
        'Narrow the plan',
        'Select a part type or search by part. Review shelf demand, order demand and open purchases before requesting a quote.',
        'Find one part to review its order demand, shelf demand and incoming supply.',
      ],
      [
        'Question the timing',
        'Use **Why this quantity?** to follow the calculation. Check delivery timing separately. A purchase can cover units yet arrive too late for a build.',
        'Why this quantity explains the balance. Check timing before placing another order.',
      ],
      [
        'Identify a supplier',
        'Use **Suppliers** for the part to check terms and pack sizes. Carry the reviewed requirement into a quote request if purchasing is appropriate.',
        'Supplier terms help you decide whom to ask for a price and how much to request.',
      ],
    ],
  ),
  overview(
    'quotes',
    'Follow one request from the quantity needed to a supplier choice and draft order.',
    ['quote', 'quote-replies', 'quote-cost', 'quote-award'],
    'You can compare like quantities and see where a quote becomes a draft order for review.',
    [
      [
        'Keep one request together',
        'Open **Supplier Quotes** for saved requests. You can also start a new request from Inventory or Purchasing MRP.',
        'Supplier Quotes brings requests and replies together under one RFQ number.',
      ],
      [
        'Choose the RFQ',
        'Confirm the item, requested units and suppliers. A reply belongs to that request and supplier.',
        'Select the exact RFQ to review what each supplier was asked to quote.',
      ],
      [
        'Compare what arrives',
        'Check price basis, packs, lead time and any minimum order. Seven needed can mean buying two packs of five.',
        'Compare the amount you would actually buy. Pack prices and unit prices need different calculations.',
      ],
      [
        'Check delivered cost',
        'Review totals by currency, including freight and other charges. Choosing a supplier can start a draft PO. The order still needs approval and issue.',
        'Check delivered totals by supplier and currency before starting an order for approval.',
      ],
    ],
  ),
  overview(
    'purchase-orders',
    'See how a PO moves through approval, delivery, inspection and follow-up.',
    ['po-draft', 'po-approve', 'po-receive', 'po-delivery'],
    'You can tell whether to prepare, follow up, receive or verify an existing posting.',
    [
      [
        'Find the order',
        'Start in **Purchase orders**. Check supplier, order number and status. A draft, an approval and an issued PO are different stages.',
        'Purchase orders connects the approved terms with deliveries and follow-up.',
      ],
      [
        'Match the supplier',
        'Search for the order or part. Confirm the original issued revision before proposing an amendment, a cancellation or a repeat purchase.',
        'Use the order number or a part to find the right record.',
      ],
      [
        'Check the agreement',
        'Compare purchase units with stock units, delivery dates and freight. Record what the supplier promised separately from what you requested.',
        'Compare order units, stock units and delivery terms on the order lines.',
      ],
      [
        'Reconcile receipts',
        'In **Receiving**, check usable, held, returned and remaining quantities. After a lost reply, check the original action before starting another.',
        'Receipt balances separate stock you can use from holds, returns and the remaining order.',
      ],
    ],
  ),
  overview(
    'parts',
    'Understand how a proposed item enters Engineering review.',
    ['parts', 'new-bom', 'approve-ecn'],
    'You can choose between updating the right item and proposing a separate one.',
    [
      [
        'Check the item first',
        'Choose **Parts** to propose a new part or a change to its master fields. Start by searching for an existing number.',
        'Engineering Parts is where a new part or a change to its details begins.',
      ],
      [
        'Verify identity',
        'Search by number or description. Confirm the description and unit. A similar-looking item may have a different stock unit.',
        'A search can prevent an unnecessary duplicate.',
      ],
      [
        'Decide what to change',
        'Open a match to review it. Use **Duplicate part** only for a different identity. Check inherited fields such as location and classification.',
        'Check the existing part before deciding whether to edit it or start a separate identity.',
      ],
      [
        'Send a proposal',
        'Save work as a preliminary and submit it when ready. Track approval and release in **ECNs**. Verify the next source update before relying on the new part.',
        'Confirm the stock unit and class. A preliminary still goes through engineering review.',
      ],
    ],
  ),
  overview(
    'bom-editor',
    'Understand where a component is used before changing a design.',
    ['find-bom', 'edit-bom', 'copy-assembly', 'review-bom'],
    'You can identify a parent, check a specific occurrence and choose a review path.',
    [
      [
        'Open the parent',
        'In **BOM Editor**, find the assembly and check its revision. Confirm whether you are looking at captured data or a saved preliminary.',
        'BOM Editor starts with an assembly and its revision.',
      ],
      [
        'Follow the structure',
        'Open a parent from **Find BOMs**. Each line represents one occurrence. The same part may appear in more than one position.',
        'Open the assembly to see its immediate components.',
      ],
      [
        'Choose an occurrence',
        'Check the item, unit, quantity per parent and instructions. If a change belongs to one design, check for shared assemblies before editing.',
        'An occurrence is one placement of a part. Check its own quantity and instructions.',
      ],
      [
        'Review the impact',
        'Use **Where used** and **Find in entire BOM** to check the impact. Save as a preliminary and submit the reviewed revision through ECNs.',
        'Where used helps you see which other assemblies could be affected before you submit a change.',
      ],
    ],
  ),
  overview(
    'bom-bulk',
    'Compare a replacement across parents or preview a worksheet before staging it.',
    ['bulk-replace', 'import-bom', 'where-used', 'approve-ecn'],
    'You can choose the right input and identify which parents still need approval.',
    [
      [
        'Set a clear scope',
        'Open **Bulk Changes** after selecting the original component or parent in BOM Editor. Check the starting part before doing anything to several assemblies.',
        'Bulk Changes starts from a selected component or destination parent.',
      ],
      [
        'Review replacements',
        'For a replacement, find affected occurrences. Check the unit and actual usage at each position. Repeated parts can have different instructions.',
        'Replacement searches for affected positions. You decide which ones to include.',
      ],
      [
        'Check worksheet rows',
        'For a worksheet, choose **Import a spreadsheet**, confirm the destination and preview the pasted rows. Review signed and repeated quantities individually.',
        'For a worksheet, switch to Import a spreadsheet and check its destination.',
      ],
      [
        'Review the proposal',
        'Give the change a reason, then stage it for review. Check each proposed parent in the change set before approval.',
        'Preview pasted cells before staging. A staged proposal still needs review.',
      ],
    ],
  ),
  overview(
    'ecns',
    'Follow a saved change from review to a verified release.',
    ['approve-ecn', 'release-status', 'review-bom'],
    'You can distinguish a proposal, an approval and a verified posting.',
    [
      [
        'Find the proposal',
        '**ECNs** lists engineering change notices. Check the selected part, proposed revision and reason. A preliminary has to be submitted before it reaches this queue.',
        'The ECN queue brings submitted changes to the reviewer.',
      ],
      [
        'Understand the reason',
        'Read why the change was requested. Confirm the intended effective date, serial scope and any affected assemblies.',
        'Start with the proposed revision and the reason for the change.',
      ],
      [
        'Inspect the differences',
        'Compare the proposed and previous fields. Check quantities, units, repeated placements and release warnings before making a decision.',
        'Review the differences line by line, including the units per parent.',
      ],
      [
        'Verify the destination',
        'Confirm the company and available release action. Check status after approval. An approved change can still be waiting for delivery or verification.',
        'Confirm the destination. This example is in practice. Approval and verified release are separate checkpoints.',
      ],
    ],
  ),
  overview(
    'drawings',
    'Find the right drawing revision and decide whether to keep a copy on this computer.',
    ['drawings', 'vault-files', 'stock-detail'],
    'You can review a drawing and tell which revision a local copy represents.',
    [
      [
        'Find a file',
        'Open **Drawings** to search the drawing library. Start with the part number in the filename and check for more than one revision.',
        'Drawings brings the library search and the PDF preview together.',
      ],
      [
        'Check the revision',
        'Compare the part and revision with the job. A familiar filename alone cannot establish that a drawing applies.',
        'Start with a part number and compare the matching filenames.',
      ],
      [
        'Inspect the pages',
        'Choose the file and use the page controls to verify the drawing. Ask Engineering if the job and drawing disagree.',
        'Choose the matching revision and review its pages before use.',
      ],
      [
        'Prepare for offline use',
        'Choose **Keep offline** if needed. Look for **Saved offline**, then recheck the original revision when you reconnect.',
        'Keep offline saves a local copy. Recheck the revision when you are back on the network.',
      ],
    ],
  ),
  overview(
    'vault',
    'See the difference between Vault files, items and their linked revisions.',
    ['vault-files', 'vault-details', 'vault-versions', 'vault-access'],
    'You can inspect an engineering record and explain which version and connection you used.',
    [
      [
        'Use your account',
        'Open **Vault** for read-only engineering records. Check the Autodesk account, server and Vault before relying on a result.',
        'Vault shows engineering files and items that your account can inspect.',
      ],
      [
        'Choose the connection',
        'Use an open Vault session or sign in with Autodesk. Keep passwords in Autodesk. The example uses a simulated session.',
        'Connect with your own account. This tour uses a simulated Vault session.',
      ],
      [
        'Separate files and items',
        'Use **Files** for folders, filenames and versions. Use **Items** for item numbers and BOM links when the connector and account support it.',
        'Files and Items offer different ways to find the design.',
      ],
      [
        'Verify the revision',
        'Open a result to inspect its properties, version and state. If a newer file is still in progress, confirm the release with Engineering.',
        'Check the revision and release state before relying on a file.',
      ],
    ],
  ),
  overview(
    'settings',
    'Know which choices belong to you, this workstation or everyone using the service.',
    ['navigation', 'printer', 'part-types', 'permissions'],
    'You can find a preference and check who else a change would affect.',
    [
      [
        'Read the section name',
        'Open **Settings**. You see the sections your account may use. Ask a manager if a duty is missing.',
        'Settings groups shared controls and personal choices. Available sections depend on access.',
      ],
      [
        'Check shared choices',
        '**Part types** can change list visibility and routing for other users. **Users** controls access. Check the scope before saving a shared change.',
        'Part types control shared behavior such as where a shortage opens.',
      ],
      [
        'Check the workstation',
        '**Printing** holds preferred printers and copies for each document type on this computer. Confirm the choices before sending pages.',
        'Printing sets the starting choices on this computer.',
      ],
      [
        'Choose your layout',
        '**Navigation** changes how you find pages. Use the top menus or the side menu according to your preference.',
        'Navigation lets you choose a personal layout without changing other employees’ menus.',
      ],
    ],
  ),
];

export const overviewCaptions = captionsFor(overviews);
