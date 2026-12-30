import type { HandbookGuide } from './handbook';

function word(name: string, also: string, meaning: string, example: string) {
  return { name, also, meaning, example };
}

export const vocabulary = [
  word(
    'Allocation',
    'Supply assigned to a need',
    'The amount of stock or incoming supply the plan counts toward a particular need.',
    'Eight clips assigned to one build cannot cover another build at the same time.',
  ),
  word(
    'Assembly',
    'Parent',
    'An item built from other parts. An assembly can also be a component of a larger one.',
    'A panel contains decals and brackets. The panel itself goes on a frame.',
  ),
  word(
    'Assessment',
    'Skill check',
    'Evidence of what an employee demonstrated, who checked it and when.',
    'A supervisor records the observed level and date after watching the employee perform the task.',
  ),
  word(
    'Blanket',
    'Blanket agreement',
    'An agreed total that can be requested in smaller dated portions.',
    'With 50 allowed and 25 already scheduled, 25 remain available for later releases.',
  ),
  word(
    'BOM',
    'Bill of materials',
    'The parts and quantities needed for one parent assembly at a specific revision.',
    'A frame BOM calls for two brackets per frame. Three frames need six brackets.',
  ),
  word(
    'Booking',
    'Firm schedule',
    'Work center time set aside for approved work.',
    'A job booked on the only bench for Friday can move another job to Monday.',
  ),
  word(
    'Capture',
    'Snapshot',
    'A copy of the source data as it looked at a particular time.',
    'A successful check at 9:30 can leave the 9:00 capture in place if nothing changed.',
  ),
  word(
    'Credit',
    'Supplier credit',
    'A supplier’s documented reduction of what is owed. Keep the reference with the return.',
    'Two returned seals have a credit number. A third seal is still waiting for an answer.',
  ),
  word(
    'Customer PO',
    'Customer purchase order',
    'The reference the customer gave to their order with us.',
    'A customer calls about PO 808. Our sales order for that purchase has its own number.',
  ),
  word(
    'Debit',
    'Return debit',
    'A record of a claim against a supplier for returned goods. Check the supplier response separately.',
    'A debit covers two faulty parts. The carrier receipt shows when the parts left.',
  ),
  word(
    'Draft',
    'Work in progress on a form',
    'A saved version you can finish or change before submitting it.',
    'A draft purchase order can be reopened. The supplier has no issued order from that save.',
  ),
  word(
    'ECN',
    'Engineering change notice',
    'A proposal that records what will change, why, who reviewed it and the release result.',
    'One ECN can cover a new root assembly and the copied panel beneath it.',
  ),
  word(
    'Exploded BOM',
    'All positions',
    'A bill of materials opened level by level. The path shows where each part occurs.',
    'A bolt on a frame and the same bolt under a panel have different paths.',
  ),
  word(
    'Extended',
    'Quantity for the build',
    'How many units one position needs for the full build. Multiply through each level above it.',
    'Three frames × two panels × four bolts gives 24 bolts on the panel path.',
  ),
  word(
    'Form issue',
    'Issued form',
    'A copy of a specific approved layout assigned to particular work.',
    'Two jobs can use the same inspection layout. Each issue keeps its own readings.',
  ),
  word(
    'Freight',
    'Shipping charge',
    'The cost of moving the goods. Check whether the amount covers one delivery or the whole order.',
    'A $30 box plus $8 freight costs $38 before other charges.',
  ),
  word(
    'Hold',
    'Inspection hold',
    'A reason to keep material or work from moving ahead until a decision is made. Check exactly what is held.',
    'Ten delivered parts await inspection. After eight pass, two stay on hold.',
  ),
  word(
    'Kamishibai',
    'Red and green task card',
    'A two-sided reminder for a check at a station. The task record shows who checked, when and what they found.',
    'A red card reminds the worker to count four trays. Turning a card over by itself records no result.',
  ),
  word(
    'Kanban',
    'Bin refill card',
    'A signal that tells someone when, where and how much to replenish.',
    'A bin label says to request 30 clips when the bin reaches 10.',
  ),
  word(
    'Lead time',
    'Time needed',
    'Time from a named starting event to a named result. Always check which dates the screen measures.',
    'A March 1 order fully usable March 11 took ten days to become usable.',
  ),
  word(
    'Lot',
    'Batch',
    'A group of pieces tracked together under one reference.',
    'Two boxes can hold the same part but come from different lots. Keep L-7 with its original move.',
  ),
  word(
    'MRP',
    'Material requirements planning',
    'A calculation that compares what is needed with supply and shows what still has to be made or bought.',
    'A need for 13 with 10 eligible pieces and nothing incoming leaves three short.',
  ),
  word(
    'Need-by date',
    'Required date',
    'The day a specific job or order needs the part available.',
    'Parts needed Tuesday but arriving Friday are late even if the quantity is covered.',
  ),
  word(
    'Occurrence',
    'Position or path',
    'One particular use of a component. The same part number can appear in several positions.',
    'Path 2.1 is the first line inside the second panel. Changing it can leave 1.1 alone.',
  ),
  word(
    'On hand',
    'Total on hand',
    'The physical balance counted across included inventory areas. Some of it can be restricted.',
    'Five available and three restricted make eight on hand. Only five can cover the job.',
  ),
  word(
    'Operation',
    'Numbered job step',
    'A defined step in a job, with a station, instructions and its own recorded work.',
    '10 WELD and 20 WELD share a name. Match the number as well.',
  ),
  word(
    'Pack size',
    'Pieces per purchase unit',
    'The number of stock units supplied in one buying unit.',
    'Two boxes with five pieces each give ten stock units.',
  ),
  word(
    'Part number',
    'Part No.',
    'The code that identifies a specific item across screens, drawings and orders.',
    'FAB-001 identifies the bracket. Other brackets can have very similar descriptions.',
  ),
  word(
    'Pending',
    'Awaiting confirmation',
    'A decision or result still needs checking. The original request may already have succeeded.',
    'After a connection drops, reopen the same request and check its status before repeating it.',
  ),
  word(
    'Permission',
    'Access right',
    'A right given to your sign-in for a particular action.',
    'Someone who may inspect a delivery might still need another person to approve an order.',
  ),
  word(
    'Pick',
    'Gather',
    'Collect parts from the stated area and bin for a specific line of work.',
    'Gathering three of five clips leaves two still to gather.',
  ),
  word(
    'Pilot',
    'Selected employees',
    'A limited trial of a system for a chosen group.',
    'An administrator can enable a page for a small group while others keep their normal menu.',
  ),
  word(
    'Pin',
    'Pinned revision',
    'A link that keeps a specific approved document revision with the work that needs it.',
    'A job pinned to B keeps B when C is approved. A saved page shortcut has a different purpose.',
  ),
  word(
    'Planning eligible',
    'Usable for planning',
    'The part of on-hand stock in areas allowed to supply production demand.',
    'Eight on hand with three in a restricted area leaves five eligible.',
  ),
  word(
    'PO',
    'Purchase order',
    'An order to a supplier for specific items, quantities, terms and dates. Check its issue status.',
    'An issued PO for ten with six received has four still due if the line stays open.',
  ),
  word(
    'Preliminary',
    'Engineering draft',
    'A working part or BOM saved for editing and review before release.',
    'A Preliminary changes two brackets to three. The earlier released BOM still calls for two.',
  ),
  word(
    'Print inclusion',
    'Drawing in a Book',
    'The decision to include a specific drawing behind a Work Order in the production binder.',
    'A filename match helps locate a drawing. Check whether it belongs in this Book separately.',
  ),
  word(
    'Production Book',
    'Binder',
    'The set of production documents for one or more compatible units.',
    'A two-unit Book can include two serial-specific checklists and the required Work Orders.',
  ),
  word(
    'Production Orders Report',
    'Production report',
    'A planning list of the assemblies and quantities required for selected work.',
    'SO1 needs four and SO2 needs two. The row for their shared assembly can show six.',
  ),
  word(
    'QR code',
    'Printed square',
    'A square that a scanner reads to fill in an ID. You can also type the letters and numbers below it.',
    'The code on a training slip finds that person’s assignment. It cannot sign them in.',
  ),
  word(
    'Queue',
    'Waiting list',
    'Items waiting for a particular action. A print queue holds requests sent to a printer.',
    'An order in Awaiting approval needs a reviewer. A job in a print queue still needs a paper check.',
  ),
  word(
    'Receiver',
    'Receiving document',
    'A numbered record of a delivery or return against an order. It tracks what arrived and where it went.',
    'A receiver shows nine counted even when the supplier’s slip lists ten.',
  ),
  word(
    'Release',
    'Authorized portion or start',
    'A decision that makes work or part of an agreement firm. Check which record you are reading.',
    'A release for ten on a blanket makes those ten firm. Releasing a job lets the crew begin.',
  ),
  word(
    'Revision',
    'Rev',
    'An identified state of a design or instruction. Check approval, dates and the units it covers.',
    'Revision C can apply to new serials while an older job still requires B.',
  ),
  word(
    'RFQ',
    'Request for quotation',
    'A request for a supplier to price particular parts and quantities.',
    'Two suppliers can reply to one RFQ. You can compare them before drafting an order.',
  ),
  word(
    'Routing',
    'Order of operations',
    'The steps needed to build a part, the stations that can do them and which steps depend on others.',
    'Inspection must wait for welding when Weld is listed under Must finish first.',
  ),
  word(
    'Sales order',
    'SO',
    'Our record of an accepted customer order and what we agreed to provide.',
    'A line for ten with three fulfilled has seven remaining.',
  ),
  word(
    'Scenario',
    'What-if comparison',
    'A set of test inputs used to see how dates or capacity might change.',
    'Trying an earlier delivery can show a Friday finish without changing the supplier’s promise.',
  ),
  word(
    'Scrap',
    'Unusable quantity',
    'Pieces that cannot count as good output. Record the quantity and reason separately.',
    'Five good pieces and one scrapped piece give five usable pieces.',
  ),
  word(
    'Serial number',
    'Serial',
    'The identifier for one individual unit.',
    'Two aerials of the same model need separate serial numbers on their checklists.',
  ),
  word(
    'Shelf minimum',
    'Minimum stock',
    'The target quantity to keep on the shelf after covering demand.',
    'Demand for eight and a minimum of five need thirteen in total.',
  ),
  word(
    'SOP',
    'Standard operating procedure',
    'An approved way to do a task, including instructions, warnings and required checks.',
    'The station SOP shows how the two marks should line up and what to do if one is missing.',
  ),
  word(
    'Split promise',
    'Split delivery',
    'A supplier’s plan to deliver one open line in portions on different dates.',
    'Six on Tuesday and four on Friday cover ten promised pieces. Check actual receipts separately.',
  ),
  word(
    'Stage',
    'Staging',
    'Move gathered material to the place where the job will use it.',
    'After staging two of three gathered clips, one remains held at the gather step.',
  ),
  word(
    'Stock unit',
    'UOM · Unit of measure',
    'The unit used to count a part in stock. EA means each. FT means feet.',
    'One pack of five clips is 5 EA. A six-foot hose measured by length is 6 FT.',
  ),
  word(
    'Target level',
    'Required skill level',
    'The ability needed for a specific skill, person and station.',
    'Level 3 calls for independent work. A recorded level 2 leaves a gap.',
  ),
  word(
    'To Make',
    'Uncovered quantity',
    'How much the plan still needs after applying eligible supply. Check the delivery dates separately.',
    'Two incoming pieces can take To Make to zero even if both arrive two days late.',
  ),
  word(
    'Trigger',
    'Reorder point on a card',
    'How many units remain when it is time to ask for a refill.',
    'The trigger is 10. The amount to move back to the bin is 30.',
  ),
  word(
    'Usage per parent',
    'Qty per parent',
    'How much of one component goes into one parent assembly.',
    'Three frames using two brackets each need six brackets. Enter two on the BOM.',
  ),
  word(
    'Verified original',
    'Retained PDF',
    'The generated file kept unchanged so it can be opened, saved or printed again.',
    'A new calculation can change quantities. Opening the earlier original still shows its earlier quantities.',
  ),
  word(
    'Version',
    'Saved state',
    'A specific saved copy of a file or record. Several versions can share a revision label.',
    'A later check-in can still be in work. Verify the approved revision before using a drawing.',
  ),
  word(
    'WIP',
    'Work in progress',
    'Parts that have left stock for a job and are still on that job.',
    'Two clips issued and one returned leave one clip in WIP.',
  ),
  word(
    'Work center',
    'Station',
    'A machine, bench or other place that can perform a particular operation.',
    'A bench with one daily slot can take only one job at a time.',
  ),
  word(
    'Work Order',
    'WO',
    'Instructions for making one assembly from its direct components.',
    'A Work Order for three frames can require six brackets. Printing it alone does not release the job.',
  ),
];

export type GlossaryWord = (typeof vocabulary)[number] & { chapters: HandbookGuide[] };

// Point a definition at the example that teaches the term first. A filtered
// page can still use one of its own examples when that lesson is unavailable.
const introductions: Record<string, string> = {
  BOM: 'edit-bom',
  ECN: 'approve-ecn',
  PO: 'po-draft',
  RFQ: 'quote',
  'Work Order': 'work-order',
  'Verified original': 'book-start',
  'Lead time': 'use-lead-times',
  'Need-by date': 'inventory-task-stock-recount',
  Revision: 'drawings',
  'To Make': 'net-demand',
  'Stock unit': 'excel-preview',
};

export function glossaryFor(manual: readonly HandbookGuide[]): GlossaryWord[] {
  return vocabulary.flatMap((entry) => {
    const first = introductions[entry.name];
    const chapters = manual
      .filter(({ chapter }) => chapter.words.includes(entry.name))
      .sort((a, b) => Number(b.chapter.lesson === first) - Number(a.chapter.lesson === first));
    return chapters.length ? [{ ...entry, chapters }] : [];
  });
}
