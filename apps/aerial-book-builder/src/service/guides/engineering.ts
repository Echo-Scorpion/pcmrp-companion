import type { Guide } from './guide';

export const engineering: Guide[] = [
  {
    id: 'parts',
    page: 'parts',
    title: 'Create, duplicate or edit an inventory part',
    summary: 'Prepare a new part or send a description, unit or Part/Assembly change to ECNs.',
    terms:
      'create edit existing inventory item class description unit Part Assembly location new part duplicate engineering details',
    steps: [
      [
        'Check the number',
        'Open **Engineering → Parts**. Search **Inventory** and **Preliminary parts** to see whether the part or a draft already exists.',
      ],
      [
        'Choose the starting point',
        'For a fresh item, choose **New part**. To copy an item, open its row and choose **Duplicate part**. For an existing item, open that row directly.',
      ],
      [
        'Check the engineering fields',
        'For a new number, enter the number and an accurate description. Verify **pc/MRP class**, **Part type**, **Stock unit** and **Location**. Check inherited values on a duplicate.',
      ],
      [
        'Save or submit',
        'Choose **Save preliminary** to continue later under **Preliminary parts**. When ready, enter the reason for changes to an existing item. A new part already has a reason. Choose **Submit for review**.',
      ],
      [
        'Follow the ECN',
        'Open **Engineering → ECNs** and filter to **Parts**. Check the number, proposed fields and status. Wait for verified release and a fresh capture before relying on the item in Inventory.',
      ],
    ],
    outcome:
      'A Preliminary is saved in Companion. The approved change reaches pc/MRP only after release.',
    warning:
      'Changing pc/MRP class affects whether material planning follows a BOM. For an ordinary Companion type change, use the type badge instead.',
    related: ['approve-ecn', 'new-bom', 'assign-type'],
  },
  {
    id: 'find-bom',
    page: 'bom-editor',
    title: 'Find and open an assembly BOM',
    summary: 'Browse assemblies, open an existing draft and follow a component into its own BOM.',
    terms:
      'browse find boms engineering inventory open assembly list drill down subassembly tree back previous',
    steps: [
      [
        'Open the catalog',
        'Go to **Engineering → BOM Editor**. Choose **Find BOMs** if a BOM is already open. From Inventory you can also select a part number and choose **Open BOM**.',
      ],
      [
        'Find the parent',
        'Enter an exact **BOM part number** and choose **Open BOM**, or use **Find a BOM** to search by number, description or category. Use **Show** for source BOMs or Companion drafts.',
      ],
      [
        'Confirm the version',
        'Check the part number, description and revision. A **Saved Preliminary** can include unreleased edits. Check for warnings if the pc/MRP source has changed.',
      ],
      [
        'Follow the branch',
        'Expand a component to view its children. Select a line for part details or open the child BOM to edit it. Save your work when prompted. Use **Back** to return to the previous level.',
      ],
    ],
    outcome: 'The header identifies the exact BOM and version you are viewing.',
    tip: 'Choose **Return to open BOM** in the catalog to go back without starting a different BOM.',
    related: ['edit-bom', 'where-used', 'new-bom'],
  },
  {
    id: 'new-bom',
    page: 'bom-editor',
    title: 'Create a new BOM for a new or existing parent',
    summary: 'Start a blank assembly and review any change from Part to Assembly.',
    terms: 'create new parent part BOM no existing assembly inventory item request needed',
    steps: [
      [
        'Start a blank BOM',
        'Open **BOM Editor → Find BOMs** and choose **New BOM**. Check both Inventory and saved drafts before assigning a number.',
      ],
      [
        'Choose the parent',
        'Choose **New number** and enter the new number, description, stock unit and part type. Or choose **Existing inventory item** and enter or look up a part that has no BOM. If a BOM already exists, open it instead.',
      ],
      [
        'Read the class change',
        'For an existing Part, check the notice about becoming an Assembly. That changes the way planning can include its components once released. Choose **Create preliminary BOM**.',
      ],
      [
        'Build the first level',
        'Add a component, set its **Qty per parent** and verify the unit. Add the other lines and any BOM comments, then choose **Save Preliminary**. An empty BOM cannot be submitted.',
      ],
      [
        'Send for review',
        'Choose **Review & submit…**. Check the parent, components and any class change, then choose **Submit for review**. Find the proposal under **Engineering → ECNs**.',
      ],
    ],
    outcome:
      'The new parent and its component list are ready for review. The Preliminary by itself leaves pc/MRP unchanged.',
    tip: 'Use **Engineering → Parts** when you need a standalone inventory item without components. Tracking an external part request only records that someone must create the number elsewhere.',
    related: ['parts', 'edit-bom', 'review-bom'],
  },
  {
    id: 'edit-bom',
    page: 'bom-editor',
    title: 'Replace a component and enter its usage',
    summary: 'Change a line in place, enter the quantity per parent and arrange the item order.',
    terms:
      'change part number replacement plate flat stock conversion factor amount usage quantity component drag reorder line item insert multiple',
    steps: [
      [
        'Verify the parent and occurrence',
        'Open the parent in **BOM Editor → Components**. Check the item number and description. The same part can appear in more than one place.',
      ],
      [
        'Choose the replacement',
        'Use **Replace part number** beside that occurrence or **Replace component** in line details. Enter the replacement number or search inventory. Verify its description and stock unit.',
      ],
      [
        'Enter the actual usage',
        'Enter **Usage per parent** in the new unit and choose **Apply replacement**. For a change from flat stock to plate, enter the plate usage specified for one parent. Companion does not calculate a conversion from the old usage.',
      ],
      [
        'Check the sequence',
        'Review **Qty per parent**, reference and effective dates. To move a line, drag its handle or use Alt+Up and Alt+Down. Check the item numbers. Use **Undo** to reverse the last edit if necessary.',
      ],
      [
        'Save the draft',
        'Review **BOM comments**, add an optional save description and choose **Save Preliminary**. Use **Review & submit…** when the revision is ready.',
      ],
    ],
    outcome:
      'The saved Preliminary shows the new component and its actual usage per parent. Review it before submitting to ECNs.',
    related: ['inline-component', 'review-bom', 'revision-history', 'bulk-replace'],
  },
  {
    id: 'inline-component',
    page: 'bom-editor',
    title: 'Create a component while editing a BOM line',
    summary: 'Start a part and return to the same line without losing edits to the parent.',
    terms: 'inline add new part replacement component while editing nested line',
    steps: [
      [
        'Select the exact occurrence',
        'In **BOM Editor → Components**, choose **Replace part number** beside the item or **Replace component** in line details. Confirm the parent and item number.',
      ],
      [
        'Choose what to create',
        'Choose **New part** for an inventory item. Enter the new part number, description, stock unit and part type. If the replacement needs its own components, use **New BOM** or **Duplicate BOM** instead.',
      ],
      [
        'Save the new item',
        'Choose **Save preliminary** to continue editing the part later or **Submit for review** for an ECN. Check that the new number comes back to the original replacement.',
      ],
      [
        'Apply the replacement',
        'Verify the displayed unit, enter **Usage per parent** and choose **Apply replacement**. Check the changed line, then choose **Save Preliminary** for the parent.',
      ],
      [
        'Release dependencies first',
        'Complete the new component or assembly and send it through ECNs. Wait for the required approval and source capture. Check any remaining parent warnings before submitting the parent for review.',
      ],
    ],
    outcome: 'The parent keeps your edit while the new component goes through its own review.',
    tip: 'If you cancelled before applying, enter the exact Preliminary number in **Replacement part** and press Enter.',
    related: ['inline-bom', 'parts', 'review-bom'],
  },
  {
    id: 'inline-bom',
    page: 'bom-editor',
    title: 'Start a new assembly from a component line',
    summary: 'Create or duplicate a BOM on the parent line and link the new assembly.',
    terms:
      'inline new assembly component duplicate another BOM replacement parent line child subassembly',
    steps: [
      [
        'Start from the parent',
        'In **BOM Editor → Components**, choose **Replace part number** beside the exact item. You can also use **Replace component** in line details.',
      ],
      [
        'Choose a starting point',
        'Choose **New BOM** for a blank assembly. To reuse a design, choose **Duplicate BOM** and find the source under **BOM to duplicate**. Confirm the source part number and description.',
      ],
      [
        'Name the new assembly',
        'Enter **New assembly part number** and **Assembly description**. Choose **Create preliminary BOM** or **Create duplicate**. The new design has its own Preliminary. Check that its number is now in the replacement field.',
      ],
      [
        'Set the actual usage',
        'Enter **Usage per parent** or use the suggested quantity if the units match and the amount still applies. Choose **Apply replacement**. Check that only the selected line changed. Choose **Save Preliminary** for the parent.',
      ],
      [
        'Finish the new design',
        'Open the child BOM and edit its components. Use **Back** to return to the parent. Submit the child for review first, then wait for approval and capture before submitting the parent.',
      ],
    ],
    outcome:
      'The parent references the new assembly. The original source design remains available to other BOMs.',
    tip: 'After cancelling a replacement, enter the exact new assembly number in **Replacement part** and press Enter to use the existing Preliminary.',
    related: ['inline-component', 'new-bom', 'duplicate-bom', 'review-bom'],
  },
  {
    id: 'duplicate-bom',
    page: 'bom-editor',
    title: 'Duplicate a BOM under a new part number',
    summary: 'Give a reusable design its own assembly number and description.',
    terms:
      'duplicate copy clone entire BOM aerial reusable variant translated decals english spanish new part description',
    steps: [
      [
        'Find the original',
        'In **BOM Editor → Find BOMs**, locate the source assembly and check the number and description. Choose **Duplicate** on that row.',
      ],
      [
        'Review what will copy',
        'Check the indicated source revision and direct component count. Enter your **New assembly part number** and edit **Assembly description** to identify the new design.',
      ],
      [
        'Create the duplicate',
        'Choose **Create duplicate** and verify the new parent number at the top of the editor before changing any components.',
      ],
      [
        'Update only the differences',
        'Replace the direct components that differ. For example, replace English decals with Spanish part numbers. When a decal belongs to a shared subassembly, copy that branch first so the original design stays intact.',
      ],
      [
        'Review the new design',
        'Save the Preliminary. Check the new assembly, units and component list in **Review & submit…**. Leave serial scope empty for a reusable design. Submit the revision to ECNs.',
      ],
    ],
    outcome:
      'The new assembly has its own Preliminary. Unchanged subassemblies still refer to their existing part numbers.',
    warning:
      'Opening and editing a shared subassembly can affect every parent using it. Use **Where used** before deciding what to copy.',
    related: [
      'bomcopy-task-shared-positions',
      'copy-assembly',
      'copy-branch',
      'where-used',
      'review-bom',
    ],
  },
  {
    id: 'copy-branch',
    page: 'bom-editor',
    title: 'Copy one branch for a specific serial number',
    summary: 'Isolate a changed subassembly and record which serial the proposal belongs to.',
    terms:
      'one serial number unique serialized aerial specific branch assembly variant path copy direct occurrence scope decals',
    steps: [
      [
        'Identify the exact path',
        'Use **Find in entire BOM** and **Where used** to check the parent, item and other assemblies sharing this branch. If the parent is shared too, start with a separate parent for this design.',
      ],
      [
        'Prepare the destination',
        'Choose a different, unused inventory number for the copied subassembly. If it does not exist, prepare it in **Engineering → Parts** and wait for release and a fresh capture.',
      ],
      [
        'Copy the occurrence',
        'Open the immediate parent, save the Preliminary and choose **Copy a BOM branch**. Select the exact item and check **Selected component path**. Enter the **Destination part number**.',
      ],
      [
        'Verify both drafts',
        'Choose the source revision and occurrences to copy, enter a reason and choose **Copy branch and update parent**. Review both saved Preliminaries. Edit the new branch and confirm only the intended parent line points to it.',
      ],
      [
        'Identify the serial',
        'In **Review & submit…**, expand **Effective date and serial scope** and enter the serial on the applicable proposal. Submit the dependent changes for review and verify their scope in ECNs.',
      ],
    ],
    outcome:
      'The copied subassembly and updated parent have separate Preliminaries for review. The original child BOM remains shared by its other parents.',
    warning:
      'Serial scope records intent. It does not create a second active BOM for the same part number in pc/MRP. Routine production delivery is blocked for a serial-scoped revision. Confirm the release plan with Engineering.',
    related: ['copy-assembly', 'duplicate-bom', 'parts', 'where-used'],
  },
  {
    id: 'where-used',
    page: 'bom-editor',
    title: 'See who else uses an assembly',
    summary: 'Find a component, trace its parents and see which open sales orders may be affected.',
    terms:
      'who else uses this assembly where used reverse lookup sales order filter branch route aerial path tree find component nested level',
    steps: [
      [
        'Find an occurrence',
        'In **BOM Editor**, open the parent and choose **Find in entire BOM**. Enter a number, description or reference. Filter by **Assembly level** for direct or nested matches.',
      ],
      [
        'Check the right BOM',
        'Use the match to open its parent, then open the assembly whose usage you want to check. Confirm its part number, the **As of** date and whether Preliminary child BOMs are included.',
      ],
      [
        'Inspect direct parents',
        'Choose **Where used**. Check the parent BOM, item number, quantity per parent and reference for each occurrence.',
      ],
      [
        'Trace the impact',
        'Choose **Assembly paths**. Filter the results and expand a route to follow it from the aerial to the component. Choose **Open sales orders** to see orders tied to those paths.',
      ],
    ],
    outcome:
      'You have a list of affected parents and orders for the selected date. Use it to decide whether to edit a shared design or copy one branch.',
    related: ['copy-branch', 'bom-report', 'edit-bom'],
  },
  {
    id: 'bom-report',
    page: 'bom-editor',
    title: 'Print a BOM and check material impact',
    summary: 'Calculate requirements for a build quantity and compare your draft with the source.',
    terms:
      'quantities reports print save PDF exploded single level material impact BOM analysis quantity preview',
    steps: [
      [
        'Confirm the inputs',
        'Open the assembly and check the active revision. Choose **Quantities & reports**, set **As of** and **Build quantity**, and decide whether to **Include Preliminary child BOMs**.',
      ],
      [
        'Choose the report',
        'Use **Report** to choose a direct or exploded view. Verify the parent and quantities. Review the warnings for any missing, skipped or incomplete branches.',
      ],
      [
        'Save or print',
        'Choose **Save PDF** for a file or **Print** to review the print preview. Confirm the file or printer destination.',
      ],
      [
        'Compare the draft',
        'Choose **Material impact**. Check which components and quantities differ from the source. Look again at the source revision, effective date and any warning before using the comparison.',
      ],
    ],
    outcome:
      'You have a report for the selected assumptions. An analysis preview does not release the changes or place orders.',
    related: ['where-used', 'review-bom', 'net-demand'],
  },
];
