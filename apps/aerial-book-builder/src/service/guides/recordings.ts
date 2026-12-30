import { dispatchCaptions } from './dispatchLessons';
import { salesCaptions } from './salesLessons';
import { documentsCaptions } from './documentsLessons';
import { leanCaptions } from './leanLessons';
import { pickCaptions } from './pickLessons';
import { timingCaptions } from './timingLessons';
import { planningCaptions } from './planningLessons';
import { connectorCaptions } from './connectorLessons';
import { shellCaptions } from './shellLessons';
import { buyerTasksCaptions } from './buyerTasks';
import { bomcopyTasksCaptions } from './bomcopyTasks';
import { receiptsTasksCaptions } from './receiptsTasks';
import { mrpTasksCaptions } from './mrpTasks';
import { quotesTasksCaptions } from './quotesTasks';
import { inventoryTasksCaptions } from './inventoryTasks';
import { booksTasksCaptions } from './booksTasks';
import { vaultTasksCaptions } from './vaultTasks';
import { settingsTasksCaptions } from './settingsTasks';
import { recoveryTasksCaptions } from './recoveryTasks';
import { bomreviewTasksCaptions } from './bomreviewTasks';
import { engineeringTasksCaptions } from './engineeringTasks';
import { productionTasksCaptions } from './productionTasks';
import { workspaceCaptions } from './workspaceCaptions';
import { productionCaptions } from './productionCaptions';
import { buyerCaptions } from './buyerCaptions';
import { engineeringCaptions } from './engineeringCaptions';
import { overviewCaptions } from './overviews';
import { operationsCaptions } from './operationsTutorials';
import { designCaptions } from './designTutorials';
import { supplyCaptions } from './supplyTutorials';
import { courseCaptions } from './courses';
import { captionTimeline } from './videoTimeline';

export { timecode } from './videoTimeline';

// One cue per real action or result. The recorder, player and transcript all
// use this timeline. Times are independent of the speed of the build machine.
const captions = {
  ...courseCaptions,
  ...dispatchCaptions,
  ...salesCaptions,
  ...documentsCaptions,
  ...leanCaptions,
  ...pickCaptions,
  ...timingCaptions,
  ...planningCaptions,
  ...connectorCaptions,
  ...shellCaptions,
  ...buyerTasksCaptions,
  ...bomcopyTasksCaptions,
  ...receiptsTasksCaptions,
  ...mrpTasksCaptions,
  ...quotesTasksCaptions,
  ...inventoryTasksCaptions,
  ...booksTasksCaptions,
  ...vaultTasksCaptions,
  ...settingsTasksCaptions,
  ...recoveryTasksCaptions,
  ...bomreviewTasksCaptions,
  ...engineeringTasksCaptions,
  ...productionTasksCaptions,
  ...overviewCaptions,
  ...operationsCaptions,
  ...designCaptions,
  ...supplyCaptions,
  ...engineeringCaptions,
  ...workspaceCaptions,
  ...productionCaptions,
  ...buyerCaptions,
  welcome: [
    'Check the Inventory connection before starting work.',
    'Select a part number to see its details.',
    'Use Request quote to take this part straight into Purchasing.',
    'Check the requested item without saving a request.',
    'Choose Back to return to the part you were looking at.',
    'The original selection stays open in Inventory.',
  ],
  navigation: [
    'Choose Collapse side menu to save space for wide tables.',
    'Press Ctrl+K to reopen page search. Type the name of the task.',
    'Select the matching page.',
    'Open Settings to change your menu layout.',
    'Choose Navigation. This setting is personal to your sign-in on this computer.',
    'Check Use Top Menus to move the departments above your work.',
    'Look under Production for tasks such as Work Orders.',
    'Clear Use Top Menus to bring back the searchable side menu.',
    'Choose Back to return to Work Orders.',
    'Find a page is available again.',
  ],
  'find-part': [
    'In Inventory, enter part of the description.',
    'Open Advanced search to narrow the results.',
    'Combine two terms with & to require both.',
    'Choose Show matching parts.',
    'Select the part number to open its details.',
    'Check the description and quantities on the Inventory tab.',
  ],
  'supplier-prices': [
    'Choose the part number in Inventory.',
    'Open Pricing to compare vendor records.',
    'Look at the price breaks for the quantity you need.',
    'Compare the next supplier’s price and unit for the same part.',
  ],
  'assign-type': [
    'Choose the type badge beside the part you want to change.',
    'Select an existing part classification.',
    'Check the part number before you apply a shared change.',
    'Look for confirmation before closing the editor.',
  ],
  'book-start': [
    'Open Book Builder in Production.',
    'Select a sales order. The preview opens automatically.',
    'Review the selected units and the component list.',
    'Expand or collapse a branch to check what belongs to it.',
    'Use Clear selection when you want to start another Book.',
    'The empty selection is ready for the next order.',
  ],
  'production-report': [
    'Open Production Reports.',
    'Enter the sales order number for the report.',
    'Check the rows and totals before creating a file.',
    'Choose Generate PDF for every matching row across the pages.',
    'Use Save PDF to keep a copy, or Print report for paper.',
  ],
  'work-order': [
    'Open Work Orders in Production.',
    'Choose Search assemblies.',
    'Select the assembly. Check its number and description.',
    'Enter how many to make in Manual quantity.',
    'Choose Add to include it in this group.',
    'Review the selected assemblies and quantities before generating packets.',
  ],
  'net-demand': [
    'Locate the part in Purchasing MRP.',
    'Select its Make or buy figure for the calculation.',
    'Read the order demand and shelf requirement separately.',
    'See how much stock and open PO supply can be used.',
    'Check which demands received that supply.',
  ],
  'supplier-terms': [
    'Open Suppliers for the part you want to buy.',
    'Select the supplier whose terms you want to review.',
    'Check the price and purchasing terms for this part.',
    'Use Request quote when you need a fresh price.',
    'Confirm the part and quantity on the new request.',
  ],
  'export-excel': [
    'Filter Inventory to the rows you need in the workbook.',
    'Choose Export Excel. In Windows, select where to save the file.',
    'Wait for confirmation. All matching rows are included, even off screen.',
    'For a separate workbook of components, open BOM Editor.',
    'Select the parent in Find BOMs.',
    'Check the current usage. The workbook can include unsaved changes.',
    'Export Excel saves this BOM level without creating a revision.',
    'Check the confirmation, then open the workbook from its saved location.',
  ],
  'inline-component': [
    'Choose Replace part number on the exact parent line.',
    'Choose New part to create an inventory item from this line.',
    'Enter its new part number.',
    'Describe the new stock item.',
    'Set its stock unit. This plate is measured in feet.',
    'Choose its Companion part type.',
    'Save the Preliminary. You can also submit the part for review now.',
    'Back on the same line, enter actual usage in the new unit.',
    'Apply the replacement to this occurrence only.',
    'Save the parent Preliminary while the new part goes through its own ECN.',
    'Approve and capture the new part before submitting the parent.',
  ],
  'inline-bom': [
    'Open the replacement on the parent line that needs a different assembly.',
    'Choose Duplicate BOM for a copy. Use New BOM for a blank design.',
    'Find the source assembly and check its description.',
    'Enter a unique new assembly number.',
    'Give the copy its own description.',
    'Create the duplicate as an independent Preliminary.',
    'Both units are EA. Reuse 5 only if it is still the right quantity.',
    'Apply the new assembly to this line only.',
    'Save the parent Preliminary.',
    'Finish the child BOM and release it through ECNs before the parent.',
  ],
  'part-purchasing': [
    'Select the part number in Inventory.',
    'Choose Purchasing in Part details.',
    'Check recent POs, remaining stock units and the source date.',
    'Compare the supplier’s part number, lead time and terms.',
    'Use Price breaks for quantity pricing or Request quote on a specific supplier.',
    'Open the Buyer report for this part.',
    'Confirm the matching part and the stock quantity still due.',
  ],
  'receiver-documents': [
    'Open Purchase orders in Purchasing.',
    'Locate the PO by number and supplier.',
    'Under Receipt history, check the receiver and packing slip.',
    'Select the delivery to document. The newest is selected first.',
    'Print receiver uses the original receipt terms and related movements.',
    'Use this Export Excel for the selected receiver, with balances for the full PO line.',
    'Confirm the saved workbook. Choose All receivers to include every delivery instead.',
  ],
  'multi-quote': [
    'In Purchasing MRP, select the first part you need to quote.',
    'Add another part. It can appear on requests to competing vendors.',
    'Select the third part, even if only one supplier carries it.',
    'Choose Quote selected to review all three parts.',
    'Compare the two groups. The shared part appears in both requests.',
    'Create the two requests after checking which parts each supplier can quote.',
    'Check the first saved RFQ number.',
    'Select the next RFQ to see its supplier and quantities.',
    'Prepare each request for the correct supplier. Saving the RFQ sends no email.',
  ],
  'whole-quote': [
    'Open the saved RFQ and choose Enter quote from the supplier who answered.',
    'Check the RFQ number and enter the supplier quote reference.',
    'Enter the payment terms shared by this quote.',
    'Record $8 freight once for the whole offer.',
    'Enter $30 for the quoted fasteners. Entering a price selects the line.',
    'This supplier priced a pack, so choose the pack basis.',
    'Each pack holds 10 EA.',
    'The supplier requires at least two packs. We will receive twenty pieces for seven requested.',
    'Enter the 10% discount on the fasteners.',
    'Apply 5% tax to that line.',
    'The cable costs $2 per foot. Keep its per-unit basis.',
    'Only after confirming every other blank charge is zero, fill those blanks together.',
    'Confirm the selected lines and save this supplier’s quote.',
    'Check $78.50 in merchandise plus $2.70 tax and $8 freight. The delivered total is $89.20.',
  ],
  'quote-replies': [
    'Match the saved RFQ and supplier. Choose Record reply beside the part.',
    'Enter the amount the supplier quoted for one pack.',
    'Set Price basis to a pack and confirm the currency.',
    'Enter the number of stock units in one pack.',
    'Enter the supplier’s lead time when known.',
    'Save this supplier’s reply.',
    'For 7 EA, two packs of 5 at $10.50 cost $21. Compare other replies for the same requirement.',
  ],
  'quote-award': [
    'Open Supplier Quotes in Purchasing.',
    'Select the RFQ to compare its replies.',
    'Check related orders before placing another one.',
    'Compare the same part. North offers 2 packs of 5 for $36.50. Central offers 7 loose for $49.',
    'Choose North for the brackets after confirming shipping, prices and delivery.',
    'Only the bracket is selected. The tubing has one offer and needs a decision.',
    'Confirm the selected supplier, currency and chosen amount.',
    'Create a draft for these selected lines from North Supply.',
    'Check the new draft number. Other suppliers need their own drafts.',
  ],
  'po-draft': [
    'Choose Create draft PO for the supplier and currency you selected.',
    'Check the purchase unit. Two packs of five supply ten brackets for seven requested.',
    'Enter the agreed payment terms.',
    'Enter Main building under Ship to.',
    'Set the requested delivery date and check each expected date.',
    'Save draft to keep the order for later.',
    'Submit for approval when the contents and terms are ready.',
    'Check Awaiting approval. No pc/MRP order has been issued yet.',
  ],
  'po-approve': [
    'Open Awaiting approval and check the proposal.',
    'Check the supplier, parts, quantities, dates and payment terms.',
    'On this connection approval records a decision in Companion only.',
    'Release required means approval alone adds no incoming stock.',
    'Issue to pc/MRP stays disabled until a supported destination is available.',
    'Return to Approved to follow up. Check the original before starting another.',
  ],
  'po-receive': [
    'On a practice connection, the approver can approve and issue the order together.',
    'Verify the resulting practice PO number.',
    'Choose Receive on the delivered part.',
    'Enter the packing slip and check the date.',
    'Only five of ten arrived. Enter 5 EA, even if they came in one pack.',
    'Choose Receive into stock for usable goods.',
    'Verify five usable and five remaining on this same line.',
    'Open Receipt history to check the slip and receiver number.',
    'Match the recorded receiver and slip to this delivery before entering another one.',
  ],
  'po-inspect': [
    'On an issued practice order, choose Receive on the part to inspect.',
    'Enter the packing slip. Check the date and all ten received pieces.',
    'Select Hold for inspection before receiving.',
    'Receive into inspection keeps these pieces out of usable stock.',
    'After inspection, match the receiver number and choose Release.',
    'Only eight passed. Enter 8 to leave the other two on hold.',
    'Release the accepted pieces to stock.',
    'Eight are usable. Two still need a decision even though nothing remains due.',
  ],
  'po-correct': [
    'Only eight arrived, but ten were entered into inspection. Check the receiver and slip.',
    'Choose Correct for a count error on this held receipt.',
    'Enter the excess count of 2. This is the amount to subtract.',
    'Explain what the physical count showed.',
    'Confirm Correct receipt on the practice order.',
    'Eight are in inspection, two are due again and there is no supplier debit.',
  ],
  'po-return': [
    'All ten arrived. Eight passed and two are still in inspection.',
    'When the two faulty pieces go back, choose Return to vendor on their receiver.',
    'Confirm the inspection date and the two held pieces going back.',
    'Record the reason for the physical return.',
    'Confirm Return to vendor to create a separate practice debit.',
    'Eight are usable, two returned and zero remain due on this PO.',
    'Keep the debit number. The credit reminder stays open for the supplier’s response.',
    'A paid replacement needs a separate order. Check with the supplier before starting one.',
  ],
  'supplier-credit': [
    'Open Credit expected under Purchase orders.',
    'Match the debit to the original receiver and return.',
    'An approver can record a confirmed supplier response.',
    'Choose Credit received or No-charge replacement agreed to match the evidence.',
    'Enter the actual reference supplied by the vendor.',
    'Record the response. This closes the reminder without posting to accounting.',
    'Check the saved credit reference on the original debit.',
  ],
  'buyer-report': [
    'Open Purchase orders under Purchasing.',
    'Choose Buyer report and check the date of the pc/MRP snapshot.',
    'Choose Late to follow up on overdue lines.',
    'Select a supplier to narrow the list.',
    'Check the open stock units. Seven arrived out of twenty, so thirteen remain.',
    'Use Print report for a paper follow-up list.',
    'Export Excel saves all matching lines, including rows below the current view.',
  ],
  'supplier-delivery': [
    'Open Purchase orders under Purchasing.',
    'Choose Buyer report.',
    'Open Supplier delivery to compare the lines for each supplier.',
    'Choose All dates to include lines without a recorded due date.',
    'Two of three completed lines arrived on time. The overdue open line is counted separately.',
    'Choose the overdue count to see the outstanding order.',
    'Compare the required dates and the receipt. Six of eight boxes have arrived.',
    'Use Export Excel to keep the filtered lines and the basis for the calculation.',
    'Back to suppliers returns to the summary.',
  ],
  'box-labels': [
    'Open Purchase orders under Purchasing.',
    'Select the purchase order on the delivery.',
    'Match the Receiver to the packing slip.',
    'Open Box labels for this Receiver.',
    'Five pieces are usable. Enter two for the first box going to Stores.',
    'Add a Stores box. The remaining three pieces fill the second box.',
    'Keep the two pieces on inspection hold separate from usable stock.',
    'Check the box counts and choose Print labels for a printer or PDF.',
  ],
  'vault-files': [
    'Sign in to Vault Client 2027 and leave it open. In Companion, open Engineering → Vault.',
    'Choose Use open Vault. Confirm the connection in the Vault client.',
    'Check the account and open the Controls folder.',
    'Choose the part file. A drawing can have the same base name.',
    'Check the file version, revision and state in File details.',
    'Review earlier versions too. The latest version may still be a work in progress.',
    'Close file details to browse another item.',
    'Combine two filename terms with & to locate matching files.',
    'Check the folder. These two files have the same name but different paths.',
    'Disconnect when you are finished inspecting the files.',
    'The file list clears. Connect again whenever you need to review Vault.',
  ],
  'find-bom': [
    'Open BOM Editor in Engineering.',
    'Search the BOM catalog by part number or description.',
    'Choose the parent number to open its BOM.',
    'Check the component rows, including usage and part category.',
    'Return to Find BOMs when you need a different assembly.',
    'Return to open BOM takes you back to your previous assembly.',
  ],
  'edit-bom': [
    'In Components, find the exact line to replace.',
    'Look up the replacement part number.',
    'Enter actual usage per parent in the new unit.',
    'Choose Apply replacement to update this occurrence.',
    'Check the change and save the Preliminary.',
    'Continue to Review when you are ready to submit it.',
  ],
  'revision-history': [
    'Check the affected line and enter the revised quantity.',
    'Add a short description of this working save.',
    'Choose Save Preliminary to retain this version.',
    'Open Revision history to check the record of your changes.',
    'Compare the revision label and the description with your save.',
  ],
  'approve-ecn': [
    'Open the Engineering change notices in ECNs.',
    'Check the proposed change and the name of the submitter.',
    'Review added components and changes in quantity per parent.',
    'Verify the destination. This example uses a practice company.',
    'Choose Approve and send only when the change is ready.',
    'Check for the verified result before moving to another proposal.',
  ],
  drawings: [
    'Open Drawings in Engineering.',
    'Search by the part number in the drawing filename.',
    'Select a result and check the drawing in the preview.',
    'Choose Keep offline to store the original on this computer.',
    'Check the saved state before leaving the network.',
  ],
  'part-types': [
    'Open Settings to review the shared part types.',
    'Select Part types to find a shared classification.',
    'Choose Edit on the type you want to inspect.',
    'Review which planning lists include this type.',
    'Check the destination that opens from Shortages.',
  ],
} as const;

export type RecordingId = keyof typeof captions;
export const recordingIds = Object.keys(captions) as RecordingId[];

function buildTimeline(id: RecordingId) {
  return { id, url: '/companion-guides/' + id + '.webm', ...captionTimeline(captions[id]) };
}

const clips = new Map<string, ReturnType<typeof buildTimeline>>(
  recordingIds.map((id) => [id, buildTimeline(id)]),
);

export type Recording = ReturnType<typeof buildTimeline>;

export function recording(id: string): Recording | undefined {
  return clips.get(id);
}
