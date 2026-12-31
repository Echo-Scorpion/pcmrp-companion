export const bomreviewTasks = [
  {
    id: 'bomreview-task-design',
    page: 'bom-editor',
    title: 'Compare two BOMs and check a proposed part number',
    summary:
      'Find a moved seal or changed instruction across models, then check a manual number or accept a reserved suggestion.',
    terms:
      'compare designs assembly revisions side by side quantity find in entire BOM moved removed added search path same component renumbered units number already in use numbering policy suggestion reservation expires',
    steps: [
      [
        'Choose the two designs',
        'Open the first assembly. In **Quantities & reports**, set **Build quantity** and the date, then choose **Compare designs**. In **Right design**, enter the second assembly number and choose **Load revisions**. Check the source letter and save date in **Revision**. A save with no confirmed source cannot be selected.',
      ],
      [
        'Check the basis of the comparison',
        'Use **Match by** to pair parts or items under the same parent, or keep only exact occurrences. Choose **Run comparison**. Expand an assembly and read the quantity per parent, extended quantity and stock unit on each side. Resolve a missing branch, unclear pairing or unit change before using the totals.',
      ],
      [
        'Follow a matching line',
        'Enter a part or words from the instructions in **Search compared designs**. For example, “seal & check” requires both words. Choose **Show path** on a result and confirm its parent, line and instruction. **Moved** means surviving lines changed order. A removed search hit can mean the wording changed. Clear the search to verify the line.',
      ],
      [
        'Check your number first',
        'If the design needs a separate identity, open **Manage part numbers**. Choose the **Requested identity** and enter the proposed **Part number**. Choose **Check number**. An available result is a check at that moment. It does not reserve the number.',
      ],
      [
        'Choose whether to use a suggestion',
        'Choose **View numbering policy**. If the page says **Manual entry only**, enter a different number and check again. Where an approved rule applies, choose **Reserve a suggestion**, read the expiry and select **Use** beside the number to accept it. **Use manual entry** keeps the choice with you. Check the description and reason before submitting a request.',
      ],
    ],
    outcome:
      'You can identify the changed path and distinguish a checked number from a temporary reservation.',
    warning:
      'The example uses a training rule. A suggestion appears only when your shop has approved a rule for that request.',
    related: ['bom-report', 'external-part', 'copy-branch'],
  },
  {
    id: 'bomreview-task-operation',
    page: 'bom-editor',
    title: 'Link a station instruction and approve a substitute for one BOM line',
    summary:
      'Select the right inspection bench, keep the original line text, and limit an alternate part to one position and date range.',
    terms:
      'operation production station routing work center SOP controlled instruction version traveler inspection fallback substitute alternative spare replace component left right shortage approval effective date withdraw',
    steps: [
      [
        'Identify the exact position',
        'In **Components**, select the intended line and open **Production** in its details. Save any edits first. Check the full parent path, revision, line number and **Check effective date**. The same part can occur at another position with different instructions.',
      ],
      [
        'Choose the inspection step',
        'For a Companion procedure, choose **Assign SOP** and search the current approvals. Check the station and part. Saving pins the selected revision to just this line. Use **Link instruction** for a manual reference. For a captured line with a matching job, use **Released operation** to confirm the job ID, route, operation number, station and build date. Two steps may share a name. If no route is available, type the **Operation name** for a named preview only.',
      ],
      [
        'Record the controlled reference',
        'Check **Controlled instruction ID** and **Instruction version** against the document. Enter them for a manual link. Read the copied line text, enter a useful **Readable fallback**, give a **Link reason** and choose **Save link**. The original BOM comments and line text stay intact.',
      ],
      [
        'Propose a part for this occurrence',
        'Open **Propose a substitute**, find the **Substitute part**, and press Enter to select it. Confirm its stock unit and **Reviewed quantity per parent**. Set **Valid from** and an optional inclusive end date within the line’s effective range. Document the evidence in **Proposal reason** and submit for review.',
      ],
      [
        'Record the authorized decision',
        'A reviewer checks the part, quantity, dates and path, enters a **Decision reason** and chooses **Approve for this occurrence** or **Decline**. Check **Applies on** for the date in question. If the approval no longer holds, use **Withdraw approval** and record why.',
      ],
      [
        'Verify the traveler',
        'In **BOM comments**, open **Operation instructions · traveler preview**. Set the operation date and choose the matching station under **Named operation**. Confirm the instruction appears once. Check **Report source and revision** before printing.',
      ],
    ],
    outcome:
      'The selected operation has a readable reference. The dated substitute can appear in shortage review for that occurrence only.',
    warning:
      'Approval does not replace a component, issue stock, revise a released job or authorize a traveler. Confirm the controlled document with Production.',
    related: ['bom-comments', 'edit-bom', 'bomreview-task-production'],
  },
  {
    id: 'bomreview-task-purchasing',
    page: 'bom-editor',
    title: 'Check open PO exposure, extra packs and late parts',
    summary:
      'Allow for demand from other parents before judging the open balance. Compare a supplier’s pack cost and delivery date with the first affected need.',
    terms:
      'where used open purchase balance at risk omit parent remaining demand surplus excess supply held pegged material impact supplier pack RFQ quote cost first need late extra currency purchase line',
    steps: [
      [
        'Model only the affected uses',
        'Open the component and choose **Where used**. Expand **Open purchase balance at risk**. Select only the direct parent lines you expect to remove, then choose **Calculate exposure**. The calculation keeps requirements from other parents.',
      ],
      [
        'Trace the open balance',
        'Read **Remaining demand after omissions** and the supporting PO lines. In the example, 15 EA is still needed from an open 55 EA. That leaves 40 EA for the buyer to check. Review holds, assigned supply and any balance warning before acting.',
      ],
      [
        'Check the replacement pack',
        'In **Material impact**, set **As of** and expand **Supplier packs, cost and first affected need**. When prices are visible, select a comparable dated quote for the proposed item. Check the unit, pack size, minimum, discount and extra stock. A pack of ten covers four required pieces and leaves six.',
      ],
      [
        'Compare dates and currencies',
        'Read the first affected need and expected arrival. Here the pack arrives five days late. Check the estimated difference before switching quotes. A missing price, unavailable date or different currency can leave the estimate incomplete. Ask Purchasing to verify the offer before relying on it.',
      ],
    ],
    outcome:
      'You can give the buyer the affected PO line, the balance still needed, the extra quantity and the delivery risk.',
    warning:
      'The calculations leave purchase orders, stock, approved plans and cost records unchanged.',
    related: ['where-used', 'material-impact', 'bomreview-task-design'],
  },
  {
    id: 'bomreview-task-production',
    page: 'bom-editor',
    title: 'Find affected Books and compare a released job with a correction',
    summary:
      'Check which Work Orders may overlap a change and compare a retained instruction with the revision you selected.',
    terms:
      'review submit production book packet work order released job WO ID preparation revision history correction overlap serial effective date old instructions bench work in progress unconfirmed linked job instructions SOP version',
    steps: [
      [
        'Set the scope of the change',
        'Save the Preliminary and choose **Review**. Open **Effective date and serial scope**, enter the change date and specify a serial when appropriate. Expand **Check Production Books and Work Orders**.',
      ],
      [
        'Separate the evidence',
        'Read **Possible overlap**, **Needs confirmation** and **Closed before change**. A prepared Book proves preparation. A generated file proves generation. A released job has its own record. Open each relevant row and check the unit, sales order, dates and captured revision. Use **Older records** if needed.',
      ],
      [
        'Find an earlier job',
        'Open **Revision history** and choose the corrected revision under **Compare to**. Open **Compare retained jobs with the selected revision** and confirm **Correction effective date**. Paste the full Work Order ID and choose **Find released job**. To trace a document instead, enter its preparation ID and choose **Find preparation**.',
      ],
      [
        'Check the original instructions',
        'Expand the job. Compare **At release** with **In correction** for the same component and item. For example, a revision B job says “Check left edge” while C calls for a spacing check. Confirm the station, unit and work in progress with Production before deciding what to do.',
      ],
      [
        'Verify the station and SOP',
        'When **Linked job instructions** appears, match the operation number and bench on the retained route. Check the SOP version and who linked it. These are current Companion references. The original job stays intact.',
      ],
    ],
    outcome:
      'You can identify the job or preparation, its captured revision and the specific instruction that needs review.',
    warning:
      'Your results cover your retained preparations and jobs visible to you. Missing records or unconfirmed revisions require a separate check. Existing packets stay intact.',
    related: ['review-bom', 'revision-history', 'bomreview-task-operation'],
  },
] as const;

export const bomreviewTasksCaptions = {
  'bomreview-task-design': [
    'Open Quantities & reports on the first assembly to compare models at the same build quantity.',
    'Enter three to compare the components needed for three assemblies on each side.',
    'Choose Compare designs. The open BOM stays on the left.',
    'Enter FAB-002 on the right to compare a different model.',
    'Load revisions to check the available versions. A save without a confirmed source stays out of the list.',
    'Choose the saved revision based on source B. Check the save date as well as the revision.',
    'Part within parent keeps the same component in different branches separate.',
    'Run comparison and read any warnings before relying on the quantities.',
    'Expand FRAME. One frame per parent became two, so the extended quantities change.',
    'Search for seal & check to require both words. The search covers both sides and the instructions.',
    'Choose Show path on the moved seal. Look for its new position at 1.3.',
    'The surviving line still says Check lip. A removed search hit may just have different wording.',
    'If the model needs a different identity, open Manage part numbers.',
    'Choose Parent assembly to check a number for the whole assembly.',
    'Enter a number manually. This example tries the existing model number.',
    'Check number looks for conflicts without reserving the number.',
    'FAB-002 is already in use. Enter another number or check for an approved numbering rule.',
    'View numbering policy shows whether this request qualifies. The example uses a training rule.',
    'Reserve a suggestion makes a temporary hold. It leaves your entry in place.',
    'Choose Use SUGGESTED-2 to put the suggested number in the request.',
    'Check the expiry before submitting. You can still switch back to manual entry.',
  ],
  'bomreview-task-operation': [
    'FAB-003 occurs twice. Select line 2 for the left mounting position.',
    'Open Production in the line details. Confirm the parent path before linking anything.',
    'Set the date to check whether this line and its substitutes apply.',
    'Choose Link instruction. The fallback starts with the original line text.',
    'Both steps are called Inspection. Choose operation 3 at Bench B on the intended job and route.',
    'Enter the controlled instruction ID shown on the approved document.',
    'Copy the document version exactly. This example uses version B.',
    'Write a readable fallback for the inspector. The original line text stays intact.',
    'Give a reason that explains why this instruction belongs at Bench B.',
    'Save the link to this occurrence and operation.',
    'Open Propose a substitute to suggest an alternate for line 2 only.',
    'Enter the alternate part number and press Enter to select the matching part.',
    'Confirm the stock unit for the alternate washer.',
    'Enter five pieces per parent after verifying the required usage.',
    'Set the last valid date. Approval includes that day.',
    'Give the reviewer a specific reason and identify the position that permits the alternate.',
    'Submit the substitute for review. A proposal still needs an authorized decision.',
    'The reviewer checks the fit, quantity, position and dates, then records the decision reason.',
    'Approve for this occurrence leaves the other FAB-003 line unchanged.',
    'Check Applies on for the selected date. Approval does not issue stock.',
    'Open BOM comments to check the instruction beside the operation.',
    'Expand the traveler preview. Check the operation date.',
    'Choose Inspection at Bench B. The job, operation number and station identify the step.',
    'Confirm the spacing instruction appears once. Existing production packets stay unchanged.',
  ],
  'bomreview-task-purchasing': [
    'Open Where used for the component you may remove.',
    'Expand Open purchase balance at risk to test the effect on open supply.',
    'Select the LEFT use for this preview.',
    'Also omit RIGHT. Leave OTHER in the calculation so its demand still counts.',
    'Calculate exposure across the remaining demand and eligible purchase lines.',
    'OTHER still requires 15 EA. Check the sales order and need date.',
    'Of the 55 EA on order, 40 EA could be unused. The buyer needs to verify this balance.',
    'Record PO B12 and line 17 so Purchasing can check the open quantity and any reservation.',
    'Choose Material impact to review an example replacement of four fasteners.',
    'Set As of to the date used for this comparison and the supplier estimates.',
    'Open supplier packs to compare the first affected need with quoted lead times.',
    'Select the US dollar quote for SPECIAL. Check the price basis and discount.',
    'A ten-piece pack covers four needed pieces and leaves six extra.',
    'The estimated arrival is five days after the first affected need. Ask the supplier to confirm timing.',
    'The quoted purchase cost rises by USD 8.627 before freight, tax and other charges.',
    'Switch to the Canadian dollar offer to check the other supplier.',
    'The combined total disappears when currencies differ. No purchase order changed.',
  ],
  'bomreview-task-production': [
    'Choose Review on the saved Preliminary before submitting the change.',
    'Open Effective date and serial scope to identify the work that may be affected.',
    'Enter the Wednesday when the revised hole pattern takes effect.',
    'Limit the review to this serial. Unconfirmed matches still need a separate check.',
    'Check Production Books and Work Orders to see retained evidence.',
    'One prepared Book and two released jobs may overlap. Check all three with Production.',
    'A record without a confirmed revision stays separate. Verify its original instructions.',
    'Expand the prepared Book. Preparation alone does not authorize work on the floor.',
    'The captured line says Check left edge. Compare it with the proposed spacing check.',
    'Use Revision history when someone asks which instructions a particular job used.',
    'Choose the corrected design under Compare to. This example uses source C.',
    'Open the retained job comparison for that selection.',
    'Confirm the correction date before checking earlier work.',
    'Enter the full Work Order ID from the release. A preparation ID searches for a document instead.',
    'Find released job limits the results to the selected Work Order.',
    'Expand the release and confirm its captured revision B and routing.',
    'Read the revision C instruction beside the original. Check work in progress with Production.',
    'Check the linked SOP version for operation 3 at Bench B. This reference leaves the release intact.',
  ],
} as const;
